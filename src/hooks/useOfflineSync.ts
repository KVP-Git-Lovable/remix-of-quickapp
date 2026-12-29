import { invoiceFilePath } from '@/lib/invoiceFilePath';
import { useEffect, useCallback, useRef } from 'react';
import { useConnectivity } from './useConnectivity';
import { offlineStorage, STORES } from '@/lib/offlineStorage';
import { toast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { syncOrdersToVanStock, getTodayDateString } from '@/utils/vanStockSync';
import { visitStatusCache } from '@/lib/visitStatusCache';
import { classifySyncError, getBackoffDelay, SLOW_RETRY_THRESHOLD, type SyncErrorType, type SyncLogEntry } from '@/lib/syncErrorClassifier';
import { enrichWithBeatSnapshots } from '@/utils/offlineOrderUtils';
// Removed isSlowConnection import - sync should always attempt when online

// Global lock shared across all hook instances to prevent duplicate queue runners
let globalSyncInProgress = false;

// Dependency-ordered drain priorities: lower drains first, so parents (retailers,
// beats, visits) always sync before children (orders, invoices, check-out).
const SYNC_PRIORITY: Record<string, number> = {
  CREATE_RETAILER: 10, UPDATE_RETAILER: 10,
  CREATE_BEAT: 20, UPDATE_BEAT: 20, CREATE_BEAT_PLAN: 25, UPDATE_BEAT_PLAN: 25,
  CREATE_ATTENDANCE: 30, UPDATE_ATTENDANCE: 30,
  CREATE_VISIT: 40, CHECK_IN: 40,
  CREATE_ORDER: 50, UPDATE_ORDER: 55, CREATE_COLLECTION: 56,
  NO_ORDER: 60, UPDATE_VISIT_NO_ORDER: 60, CREATE_VISIT_LOG: 60, UPDATE_VISIT_LOG: 60,
  CREATE_COMPETITION_DATA: 60, CREATE_STOCK: 60, UPDATE_STOCK: 60,
  CREATE_RETURN_STOCK: 60, CREATE_EXPENSE: 60,
  VAN_STOCK_SYNC: 70, CHECK_OUT: 80,
  UPLOAD_PAYMENT_PROOF: 85, SEND_INVOICE: 90,
};
const priorityOf = (a: string) => SYNC_PRIORITY[a] ?? 50;


const stripRetailerClientFields = (payload: any) => {
  const clientOnlyFields = new Set([
    'quality_status',
    'verification_status',
    'syncState',
    'lastError',
    'errorType',
    '_synced',
    'cached_at',
    'tempId',
  ]);

  return Object.fromEntries(
    Object.entries(payload || {}).filter(([key, value]) => !clientOnlyFields.has(key) && value !== undefined)
  );
};

export function useOfflineSync() {
  const connectivityStatus = useConnectivity();
  
  // CRITICAL: Use useRef to prevent concurrent sync operations across renders
  const isSyncingRef = useRef(false);

  // Process sync queue when coming back online
  const processSyncQueue = useCallback(async () => {
    // Don't sync if offline
    if (connectivityStatus !== 'online') {
      console.log('📴 Offline - skipping sync');
      return;
    }
    
    // Prevent concurrent sync operations within this hook instance and across the app
    if (isSyncingRef.current || globalSyncInProgress) {
      console.log('⏳ Sync already in progress, skipping...');
      return;
    }
    
    // NOTE: Removed slow connection check - we should always attempt sync when online
    // The sync will happen in the background and won't block user actions
    
    isSyncingRef.current = true;
    globalSyncInProgress = true;

    try {
      // Helper to check if an ID is a valid UUID (from database) vs temp offline ID
      const isValidUUID = (id: string): boolean => {
        if (!id) return false;
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        return uuidRegex.test(id);
      };

      // REMOVED: recoverPermanentlyFailedOrders — items never expire now
      // REMOVED: cleanupStaleSyncItems — items stay in queue until successfully synced

      const ensureNoOrderVisitsQueued = async (existingQueue: any[]) => {
        try {
          // If for any reason the syncQueue was not populated (or was cleared), rebuild
          // UPDATE_VISIT_NO_ORDER actions from offline-cached visits.
          const today = getTodayDateString();
          const queuedKeys = new Set(
            (existingQueue || [])
              .filter((q: any) => q?.action === 'UPDATE_VISIT_NO_ORDER')
              .map((q: any) => {
                const d = q?.data || {};
                return `${d.retailerId}:${d.userId}:${d.plannedDate}`;
              })
          );

          const cachedVisits = await offlineStorage.getAll<any>(STORES.VISITS);
          const candidates = (cachedVisits || []).filter((v: any) =>
            v?.planned_date === today &&
            v?.status === 'unproductive' &&
            !!v?.no_order_reason &&
            !!v?.retailer_id &&
            !!v?.user_id &&
            !v?._synced && // Skip already synced visits
            !isValidUUID(v?.id) // Skip visits with valid UUID (already in database)
          );

          for (const v of candidates) {
            const key = `${v.retailer_id}:${v.user_id}:${v.planned_date}`;
            if (queuedKeys.has(key)) continue;

            await offlineStorage.addToSyncQueue('UPDATE_VISIT_NO_ORDER', {
              visitId: v.id,
              retailerId: v.retailer_id,
              userId: v.user_id,
              noOrderReason: v.no_order_reason,
              checkOutTime: v.check_out_time,
              plannedDate: v.planned_date,
              timestamp: v.updated_at || v.created_at || new Date().toISOString(),
            });

            queuedKeys.add(key);
          }

          if (candidates.length > 0) {
            console.log('🔁 Rebuilt missing no-order sync items from offline cache:', candidates.length);
          }
        } catch (e) {
          console.warn('⚠️ Failed to rebuild no-order sync items (non-fatal):', e);
        }
      };

      // Step 1: Get sync queue (no cleanup - all items persist until synced)
      let syncQueue = await offlineStorage.getSyncQueue();
      
      // Step 2: Only rebuild queue if there are NO existing items
      // This prevents re-adding items that are about to be processed
      if (syncQueue.length === 0) {
        await ensureNoOrderVisitsQueued(syncQueue);
        syncQueue = await offlineStorage.getSyncQueue();
      }

      if (syncQueue.length === 0) {
        isSyncingRef.current = false;
        return;
      }

      // Drop malformed items up-front so they don't wedge the queue.
      const malformed: any[] = [];
      syncQueue = syncQueue.filter((it: any) => {
        const bad =
          !it ||
          typeof it.action !== 'string' ||
          !it.action.trim() ||
          it.data === undefined ||
          it.data === null;
        if (bad) malformed.push(it);
        return !bad;
      });
      for (const bad of malformed) {
        console.warn('⚠️ Skipping malformed sync item, removing from queue:', bad);
        try {
          if (bad?.id !== undefined && bad?.id !== null) {
            await offlineStorage.delete(STORES.SYNC_QUEUE, bad.id);
          }
        } catch { /* best-effort */ }
      }


      // Dependency-ordered drain: parents (retailers/beats/visits) before
      // children (orders → collection → check-out → invoice). Stable within a
      // priority band using the item's insertion timestamp.
      syncQueue.sort((a: any, b: any) =>
        priorityOf(a.action) - priorityOf(b.action) ||
        ((a.timestamp ?? 0) - (b.timestamp ?? 0))
      );

      console.log(`🔄 Processing ${syncQueue.length} queued sync items`);


      // Helper to log sync attempts
      const logSyncAttempt = async (item: any, success: boolean, errorType?: SyncErrorType, errorMessage?: string) => {
        try {
          const logEntry: SyncLogEntry = {
            id: Date.now().toString() + Math.random().toString(36).substr(2, 6),
            syncItemId: item.id,
            action: item.action,
            timestamp: new Date().toISOString(),
            errorType,
            errorMessage,
            attemptNumber: (item.retryCount || 0) + 1,
            success,
          };
          await offlineStorage.save(STORES.SYNC_LOGS, logEntry);
        } catch (e) {
          console.warn('Failed to write sync log:', e);
        }
      };

      const verifyQueuedOrderAlreadySynced = async (item: any): Promise<boolean> => {
        // Generic "confirm-exists-before-retry": for a handful of create actions whose
        // response may have been lost on a flaky link but which actually committed
        // server-side, confirm the record exists so we clear the item instead of looping.
        // Each lookup is wrapped so a failed lookup swallows the error and returns false
        // (never throws) — only a positive existence check returns true.
        try {
          switch (item.action) {
            case 'CREATE_RETAILER': {
              const rid = item?.data?.retailer?.id || item?.data?.id;
              if (rid) {
                const { data } = await supabase.from('retailers').select('id').eq('id', rid).maybeSingle();
                if (data?.id) return true;
              }
              return false;
            }
            case 'CREATE_VISIT':
            case 'CHECK_IN': {
              const vid = item?.data?.id;
              if (vid) {
                const { data } = await supabase.from('visits').select('id').eq('id', vid).maybeSingle();
                if (data?.id) return true;
              }
              return false;
            }
            case 'CREATE_VISIT_LOG': {
              const d = item?.data || {};
              const uidv = d.user_id, ridv = d.retailer_id, dt = d.visit_date;
              if (uidv && ridv && dt) {
                const { data } = await supabase
                  .from('retailer_visit_logs')
                  .select('id')
                  .eq('user_id', uidv)
                  .eq('retailer_id', ridv)
                  .eq('visit_date', dt)
                  .maybeSingle();
                if (data?.id) return true;
              }
              return false;
            }
          }
        } catch (lookupError) {
          console.warn('⚠️ confirm-exists lookup failed (non-fatal):', lookupError);
          return false;
        }

        if (item.action !== 'CREATE_ORDER') return false;

        const queuedOrder = item?.data?.order;
        if (!queuedOrder?.id && !queuedOrder?.idempotency_key) return false;

        try {
          let matchedOrderId: string | null = null;

          if (queuedOrder.id) {
            const { data: orderById, error: orderByIdError } = await supabase
              .from('orders')
              .select('id')
              .eq('id', queuedOrder.id)
              .maybeSingle();

            if (orderByIdError) {
              console.warn('⚠️ Could not verify synced order by id:', orderByIdError);
            } else if (orderById?.id) {
              matchedOrderId = orderById.id;
            }
          }

          if (!matchedOrderId && queuedOrder.idempotency_key) {
            const { data: orderByKey, error: orderByKeyError } = await supabase
              .from('orders')
              .select('id')
              .eq('idempotency_key', queuedOrder.idempotency_key)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();

            if (orderByKeyError) {
              console.warn('⚠️ Could not verify synced order by idempotency key:', orderByKeyError);
            } else if (orderByKey?.id) {
              matchedOrderId = orderByKey.id;
            }
          }

          if (!matchedOrderId) return false;

          const { count: itemCount, error: itemsCountError } = await supabase
            .from('order_items')
            .select('id', { count: 'exact', head: true })
            .eq('order_id', matchedOrderId);

          if (itemsCountError) {
            console.warn('⚠️ Could not verify synced order items:', itemsCountError);
            return false;
          }

          if ((itemCount || 0) > 0) {
            console.log('✅ Queued order already exists in database with items, treating as synced:', matchedOrderId);
            return true;
          }

          return false;
        } catch (verificationError) {
          console.warn('⚠️ Failed verifying queued order after sync error:', verificationError);
          return false;
        }
      };

      let successCount = 0;
      let failCount = 0;
      const failedItems: any[] = [];

      // Helper to check if an item is ready for retry (respects backoff)
      const isReadyForRetry = (item: any): boolean => {
        if (item.retryCount > 0 && item.lastRetryAt) {
          const backoffDelay = getBackoffDelay(item.retryCount);
          const timeSinceLastRetry = Date.now() - new Date(item.lastRetryAt).getTime();
          if (timeSinceLastRetry < backoffDelay) {
            console.log(`⏳ Backoff: skipping ${item.action} (${Math.round((backoffDelay - timeSinceLastRetry) / 1000)}s remaining)`);
            return false;
          }
        }
        return true;
      };

      // Helper: update the local ORDERS record so the UI can render a sync status badge.
      // Only meaningful for CREATE_ORDER actions; no-op for others.
      const updateLocalOrderSyncStatus = async (
        item: any,
        patch: { sync_status: 'pending' | 'syncing' | 'retrying' | 'synced' | 'failed'; sync_error?: any; sync_attempts?: number; last_attempt_at?: string }
      ) => {
        if (item?.action !== 'CREATE_ORDER') return;
        try {
          const d = item.data || {};
          const targetId = d.order?.id ?? d.id;
          const targetKey = d.order?.idempotency_key ?? d.idempotency_key;
          const all = await offlineStorage.getAll<any>(STORES.ORDERS);
          const matches = all.filter((o: any) =>
            (targetId && o.id === targetId) || (targetKey && o.idempotency_key === targetKey)
          );
          for (const m of matches) {
            await offlineStorage.save(STORES.ORDERS, { ...m, ...patch });
          }
        } catch (e) {
          console.warn('updateLocalOrderSyncStatus failed (non-fatal):', e);
        }
      };

      // Process a single sync item with error handling
      const processAndHandleItem = async (item: any): Promise<void> => {
        const attemptNumber = (item.retryCount || 0) + 1;
        await updateLocalOrderSyncStatus(item, {
          sync_status: 'syncing',
          sync_attempts: attemptNumber,
          last_attempt_at: new Date().toISOString(),
        });
        try {
          console.log(`⏳ Syncing ${item.action}...`, item.data);

          // Process each sync item based on action type
          await processSyncItem(item);

          // Log success (no separate verification query — RPC already confirms)
          await logSyncAttempt(item, true);

          // Remove from queue after successful sync. For CREATE_ORDER the local
          // ORDERS record was already deleted inside processSyncItem; any remaining
          // matches are marked synced defensively.
          await offlineStorage.delete(STORES.SYNC_QUEUE, item.id);
          await updateLocalOrderSyncStatus(item, {
            sync_status: 'synced',
            sync_error: null as any,
            sync_attempts: attemptNumber,
            last_attempt_at: new Date().toISOString(),
          });
          console.log(`✅ Successfully synced ${item.action}`);
          successCount++;
        } catch (error: any) {
          const errorMsg = error?.message || error?.toString() || 'Unknown error';
          const classified = classifySyncError(error);
          const errorType: SyncErrorType = error?.__errorType || classified;
          const forceFailed = !!error?.__forceFailed;
          const newRetryCount = (item.retryCount || 0) + 1;

          const alreadySynced = await verifyQueuedOrderAlreadySynced(item);
          if (alreadySynced) {
            await logSyncAttempt(item, true);
            await offlineStorage.delete(STORES.SYNC_QUEUE, item.id);
            await updateLocalOrderSyncStatus(item, {
              sync_status: 'synced',
              sync_error: null as any,
              sync_attempts: attemptNumber,
              last_attempt_at: new Date().toISOString(),
            });
            console.log(`✅ Recovered ${item.action} after post-sync verification`);
            successCount++;
            return;
          }

          console.error(`❌ Failed to sync ${item.action}:`, {
            action: item.action,
            error: errorMsg,
            errorType,
            retryCount: newRetryCount,
            data: item.data
          });

          // Log failure
          await logSyncAttempt(item, false, errorType, errorMsg);

          failCount++;
          failedItems.push({ action: item.action, error: errorMsg, errorType });

          // CONFLICT errors: item likely already synced, remove from queue
          if (errorType === 'CONFLICT') {
            console.log(`🔄 CONFLICT for ${item.action} — treating as already synced`);
            await offlineStorage.delete(STORES.SYNC_QUEUE, item.id);
            await updateLocalOrderSyncStatus(item, {
              sync_status: 'synced',
              sync_error: null as any,
              sync_attempts: attemptNumber,
              last_attempt_at: new Date().toISOString(),
            });
            successCount++;
            failCount--;
            return;
          }

          // Terminal FAILED state:
          //  - VALIDATION errors (data mismatch that won't self-heal)
          //  - Retries reached/exceeded SLOW_RETRY_THRESHOLD
          //  - Explicitly forced (e.g. quarantined orphan payloads)
          // NETWORK errors NEVER become FAILED — they always stay RETRYING.
          const isTerminal =
            errorType !== 'NETWORK' &&
            (errorType === 'VALIDATION' || forceFailed || newRetryCount >= SLOW_RETRY_THRESHOLD);

          const nextSyncState: 'FAILED' | 'RETRYING' = isTerminal ? 'FAILED' : 'RETRYING';

          const updatedItem = {
            ...item,
            retryCount: newRetryCount,
            lastError: errorMsg,
            errorType,
            syncState: nextSyncState,
            lastRetryAt: new Date().toISOString(),
          };
          await offlineStorage.save(STORES.SYNC_QUEUE, updatedItem);

          await updateLocalOrderSyncStatus(item, {
            sync_status: isTerminal ? 'failed' : 'retrying',
            sync_error: { type: errorType, message: errorMsg },
            sync_attempts: newRetryCount,
            last_attempt_at: new Date().toISOString(),
          });

          if (item.action === 'CREATE_ORDER' && isTerminal) {
            try {
              toast({
                title: 'Order not synced yet',
                description: "Order couldn't be synced yet — it's saved and will retry automatically.",
                variant: 'destructive',
              });
            } catch {}
          }
        }
      };


      // PARALLEL BATCHING within a priority band; bands are drained sequentially
      // so a child (e.g. CREATE_ORDER) never runs before its parent (CREATE_RETAILER).
      // Items in the SAME band are independent (parents are always a lower band), so
      // raising concurrency here is dependency-safe and speeds up order-heavy syncs
      // (e.g. ~18 orders drain in 3 waves instead of 6). Kept conservative for mobile.
      const BATCH_SIZE = 6;
      const readyItems = syncQueue.filter(isReadyForRetry);

      const bands = new Map<number, any[]>();
      for (const it of readyItems) {
        const p = priorityOf(it.action);
        const arr = bands.get(p);
        if (arr) arr.push(it);
        else bands.set(p, [it]);
      }
      const sortedPriorities = Array.from(bands.keys()).sort((a, b) => a - b);
      for (const p of sortedPriorities) {
        const band = bands.get(p)!;
        for (let i = 0; i < band.length; i += BATCH_SIZE) {
          const batch = band.slice(i, i + BATCH_SIZE);
          await Promise.allSettled(batch.map(item => processAndHandleItem(item)));
        }
      }


      // SILENT SYNC: Per offline-first architecture, sync should NOT dispatch UI refresh events
      if (successCount > 0) {
        console.log('🚚 Running final van stock sync after sync complete...');
        syncOrdersToVanStock(getTodayDateString()).catch(err => {
          console.error('Error in final van stock sync:', err);
        });
      }

      if (successCount > 0 && failCount === 0) {
        console.log(`✅ Silent sync complete: ${successCount} items synced`);
      } else if (failCount > 0) {
        console.log(`⚠️ Silent sync partial: ${successCount} succeeded, ${failCount} failed`);
      }
      
      if (successCount > 0 || failCount > 0) {
        window.dispatchEvent(new Event('syncQueueUpdated'));
      }
    } catch (error) {
      console.error('❌ Error processing sync queue:', error);
      // Silent error - user can check via sync modal
    } finally {
      // Always release the lock
      isSyncingRef.current = false;
      globalSyncInProgress = false;
    }
  }, [connectivityStatus]);

  // Process individual sync items
  const processSyncItem = async (item: any) => {
    const { action, data } = item;
    
    // Helper to check if an ID is a valid UUID (from database) vs temp offline ID
    const isValidUUID = (id: string): boolean => {
      if (!id) return false;
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      return uuidRegex.test(id);
    };
    
    switch (action) {
      case 'UPDATE_VISIT_NO_ORDER':
        try {
          console.log('📝 Syncing no-order visit update:', JSON.stringify(data));
          const { visitId: noOrderVisitId, retailerId: noOrderRetailerId, userId: noOrderUserId, noOrderReason, checkOutTime, plannedDate, timestamp } = data;
          
          // Validate required fields
          if (!noOrderRetailerId || !noOrderUserId || !plannedDate) {
            console.error('❌ Missing required fields for no-order sync:', { noOrderRetailerId, noOrderUserId, plannedDate });
            throw new Error(`Missing required fields: retailerId=${noOrderRetailerId}, userId=${noOrderUserId}, plannedDate=${plannedDate}`);
          }
          
          // Use checkOutTime or timestamp as fallback
          const effectiveCheckOutTime = checkOutTime || timestamp || new Date().toISOString();
          
          // ALWAYS look up or create visit by retailer_id + user_id + planned_date
          // This ensures we handle ALL cases: offline IDs, stale cached IDs, or missing visits
          // Use order + limit to handle duplicate visits (get most recent one)
          console.log('🔍 Looking for existing visit in database for:', { noOrderRetailerId, noOrderUserId, plannedDate });
          
          const { data: existingVisits, error: lookupError } = await supabase
            .from('visits')
            .select('id')
            .eq('retailer_id', noOrderRetailerId)
            .eq('user_id', noOrderUserId)
            .eq('planned_date', plannedDate)
            .order('created_at', { ascending: false })
            .limit(1);
          
          if (lookupError) {
            console.error('❌ Error looking up visit:', lookupError);
            throw lookupError;
          }
          
          const existingVisit = existingVisits && existingVisits.length > 0 ? existingVisits[0] : null;
          
          let effectiveNoOrderVisitId: string;
          
          if (existingVisit) {
            effectiveNoOrderVisitId = existingVisit.id;
            console.log('✅ Found existing visit:', effectiveNoOrderVisitId);
            
            // Update the existing visit
            const { data: updatedVisit, error: updateError } = await supabase
              .from('visits')
              .update({
                status: 'unproductive',
                no_order_reason: noOrderReason,
                check_out_time: effectiveCheckOutTime,
                updated_at: new Date().toISOString()
              })
              .eq('id', effectiveNoOrderVisitId)
              .select()
              .single();
            
            if (updateError) throw updateError;
            console.log('✅ Visit updated with no-order reason');
            
            // Cache the updated visit with _synced flag to prevent rebuild loop
            if (updatedVisit) {
              await offlineStorage.save(STORES.VISITS, { ...updatedVisit, _synced: true });
              console.log('✅ Updated visit cached with _synced flag');
            }
          } else {
            // Create new visit
            console.log('📝 Creating new visit for no-order...');
            const { data: newVisit, error: createError } = await supabase
              .from('visits')
              .insert({
                retailer_id: noOrderRetailerId,
                user_id: noOrderUserId,
                planned_date: plannedDate,
                status: 'unproductive',
                no_order_reason: noOrderReason,
                check_out_time: effectiveCheckOutTime,
                created_at: new Date().toISOString()
              })
              .select()
              .single();
            
            if (createError) throw createError;
            
            effectiveNoOrderVisitId = newVisit.id;
            console.log('✅ No-order visit created successfully:', effectiveNoOrderVisitId);
            
            // Cache the new visit with _synced flag
            await offlineStorage.save(STORES.VISITS, { ...newVisit, _synced: true });
          }
          
          // Update visitStatusCache to ensure UI reflects the change
          await visitStatusCache.set(
            effectiveNoOrderVisitId,
            noOrderRetailerId,
            noOrderUserId,
            plannedDate,
            'unproductive',
            undefined,
            noOrderReason
          );
          console.log('✅ Visit status cache updated for retailer:', noOrderRetailerId);
          
          // REMOVED: Event dispatches after individual sync items
          // Per offline-first architecture: UI was already updated locally when the action was queued
          // Sync only backs up to server, no UI refresh needed
          console.log('✅ No-order visit synced silently to database');
        
        } catch (noOrderError) {
          console.error('❌ Error in UPDATE_VISIT_NO_ORDER:', noOrderError);
          throw noOrderError;
        }
        break;
        
        
      case 'CREATE_ORDER': {
        console.log('Syncing order creation:', data);

        // Resolve payload: prefer the queued { order, items } shape.
        // If items are missing (legacy/orphan payload), attempt recovery from local storage.
        let orderPayload: any = null;
        let itemsPayload: any[] = [];

        if (data.order && Array.isArray(data.items) && data.items.length > 0) {
          orderPayload = data.order;
          itemsPayload = data.items;
        } else {
          const targetId = data.order?.id ?? data.id;
          const targetKey = data.order?.idempotency_key ?? data.idempotency_key;
          const cachedOrders = await offlineStorage.getAll<any>(STORES.ORDERS);
          const localRecord = cachedOrders.find((o: any) =>
            (targetId && o.id === targetId) || (targetKey && o.idempotency_key === targetKey)
          );
          const recoveredItems = Array.isArray(localRecord?.items) ? localRecord.items : [];

          if (recoveredItems.length > 0) {
            orderPayload = data.order ?? localRecord ?? data;
            itemsPayload = recoveredItems;
            console.log('🩹 Recovered items from local storage for orphan CREATE_ORDER payload');
          } else {
            // Not recoverable — quarantine and force FAILED. Never insert a header-only order.
            console.error('❌ CREATE_ORDER has no items and no recoverable local record — quarantining');
            try {
              await supabase.from('failed_sync_log').upsert({
                idempotency_key: targetKey || targetId || `orphan-${Date.now()}`,
                user_id: data.order?.user_id ?? data.user_id ?? null,
                payload: data as any,
                error: 'old_format_missing_items',
                retry_count: (item.retryCount || 0),
                last_failed_at: new Date().toISOString(),
              } as any, { onConflict: 'idempotency_key' });
            } catch (logErr) {
              console.warn('failed_sync_log write failed (non-fatal):', logErr);
            }
            const err: any = new Error('old_format_missing_items');
            err.__forceFailed = true;
            err.__errorType = 'VALIDATION';
            throw err;
          }
        }

        // Ensure beat/owner snapshots are present before persisting
        const enrichedOrder = await enrichWithBeatSnapshots(orderPayload);
        // Strip non-existent columns (scheme_details, pending_amount)
        const { scheme_details, pending_amount, items: _items, ...orderClean } = enrichedOrder;

        // KEEP the order ID if it's a valid UUID (generated by offlineOrderUtils)
        const offlineOrderId = orderClean.id;
        const orderToInsert = { ...orderClean };
        if (offlineOrderId && !isValidUUID(offlineOrderId)) {
          console.log('⚠️ Stripping invalid order ID:', offlineOrderId);
          delete orderToInsert.id;
        }

        // Strip visit_id if it's not a valid UUID (offline-generated)
        if (orderToInsert.visit_id && !isValidUUID(orderToInsert.visit_id)) {
          console.log('⚠️ Stripping invalid visit_id:', orderToInsert.visit_id);
          delete orderToInsert.visit_id;
        }

        // Sanitize items: PRESERVE the original "id" field so the DB function can
        // recover product_id / variant_id from legacy mobile payloads where only
        // a composite or bare variant id was sent.
        const isUUID = (v: any) =>
          typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
        const cleanItems = itemsPayload.map((it: any) => ({
          ...it,
          product_id: isUUID(it.product_id) ? it.product_id : null,
          variant_id: isUUID(it.variant_id) ? it.variant_id : null,
          other_free_product_id: isUUID(it.other_free_product_id) ? it.other_free_product_id : null,
        }));

        // 🩹 Recover missing retailer_id from retailer_name (unique match, scoped to user)
        if (!orderToInsert.retailer_id) {
          const nameGuess = (orderToInsert.retailer_name || (orderPayload as any).retailer_name || (orderPayload as any).retailer || '').toString().trim();
          const uid = orderToInsert.user_id;
          if (nameGuess && uid) {
            let match: any = null;
            try {
              const cached = await offlineStorage.getAll<any>(STORES.RETAILERS);
              const hits = (cached || []).filter((r: any) =>
                r.user_id === uid && (r.name || '').trim().toLowerCase() === nameGuess.toLowerCase());
              if (hits.length === 1) match = hits[0];
            } catch {}
            if (!match && navigator.onLine) {
              const { data: rMatch } = await supabase.from('retailers')
                .select('id').eq('user_id', uid).ilike('name', nameGuess).limit(2);
              if (rMatch && rMatch.length === 1) match = rMatch[0];
            }
            if (match?.id) {
              orderToInsert.retailer_id = match.id;
              console.log('🩹 Recovered retailer_id from retailer_name for stuck order:', match.id);
            }
          }
        }
        // If still no retailer_id, let it fail as before (truly unrecoverable).



        // SINGLE RPC CALL: Upsert order + items in one transaction (replaces 4-5 round-trips)
        // Do not fall back to direct inserts here — that can create header-only orders if item insert fails.
        let actualOrderId = offlineOrderId;
        try {
          const { data: rpcResult, error: rpcError } = await supabase
            .rpc('sync_order_with_items', {
              p_order: orderToInsert,
              p_items: cleanItems
            });

          if (rpcError) {
            console.warn('⚠️ RPC sync_order_with_items returned an error:', rpcError.message);
            throw rpcError;
          }

          // CRITICAL: RPC returns HTTP success even on validation_error.
          // Never mark queue item as synced unless status is 'ok' or 'duplicate'.
          const rpcStatus = (rpcResult as any)?.status;
          if (rpcStatus !== 'ok' && rpcStatus !== 'duplicate') {
            const errs = (rpcResult as any)?.errors || [(rpcResult as any)?.error || 'unknown_validation_error'];
            console.error('❌ RPC validation_error - keeping in queue + logging to failed_sync_log:', errs);
            try {
              await supabase.from('failed_sync_log').upsert({
                idempotency_key: enrichedOrder?.idempotency_key || offlineOrderId,
                user_id: enrichedOrder?.user_id,
                payload: { order: orderToInsert, items: cleanItems } as any,
                error: JSON.stringify(errs),
                retry_count: (item.retryCount || 0),
                last_failed_at: new Date().toISOString(),
              } as any, { onConflict: 'idempotency_key' });
            } catch (logErr) {
              console.warn('failed_sync_log write failed (non-fatal):', logErr);
            }
            const vErr: any = new Error(`RPC ${rpcStatus || 'error'}: ${JSON.stringify(errs)}`);
            vErr.__errorType = 'VALIDATION';
            vErr.__forceFailed = true;
            throw vErr;
          }

          actualOrderId = (rpcResult as any)?.order_id || offlineOrderId;
          console.log('✅ Order + items synced via RPC:', rpcResult);

        } catch (rpcSyncError: any) {
          console.warn('⚠️ RPC sync_order_with_items failed; verifying whether the order was already persisted:', rpcSyncError?.message || rpcSyncError);

          let matchedOrderId: string | null = null;

          if (offlineOrderId && isValidUUID(offlineOrderId)) {
            const { data: existingById, error: existingByIdError } = await supabase
              .from('orders')
              .select('id')
              .eq('id', offlineOrderId)
              .maybeSingle();

            if (existingByIdError) {
              console.warn('⚠️ Could not verify order by offline id after RPC failure:', existingByIdError);
            } else if (existingById?.id) {
              matchedOrderId = existingById.id;
            }
          }

          if (!matchedOrderId && enrichedOrder?.idempotency_key) {
            const { data: existingByKey, error: existingByKeyError } = await supabase
              .from('orders')
              .select('id')
              .eq('idempotency_key', enrichedOrder.idempotency_key)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();

            if (existingByKeyError) {
              console.warn('⚠️ Could not verify order by idempotency key after RPC failure:', existingByKeyError);
            } else if (existingByKey?.id) {
              matchedOrderId = existingByKey.id;
            }
          }

          if (matchedOrderId) {
            const { count: itemCount, error: itemCountError } = await supabase
              .from('order_items')
              .select('id', { count: 'exact', head: true })
              .eq('order_id', matchedOrderId);

            if (!itemCountError && (itemCount || 0) > 0) {
              actualOrderId = matchedOrderId;
              console.log('✅ Order already exists with items after RPC verification:', matchedOrderId);
            } else {
              throw rpcSyncError;
            }
          } else {
            throw rpcSyncError;
          }
        }

        // POST-SYNC CLEANUP: Remove synced order from local storage only after
        // the server has confirmed an atomic save (ok/duplicate).
        try {
          if (offlineOrderId) {
            await offlineStorage.delete(STORES.ORDERS, offlineOrderId);
            console.log('🧹 [orderCleanup] Removed synced order from local storage:', offlineOrderId);
          }
          if (actualOrderId && actualOrderId !== offlineOrderId) {
            await offlineStorage.delete(STORES.ORDERS, actualOrderId);
          }
          if (enrichedOrder?.idempotency_key) {
            const cachedOrders = await offlineStorage.getAll<any>(STORES.ORDERS);
            const matchingOrders = cachedOrders.filter((o: any) =>
              o.idempotency_key === enrichedOrder.idempotency_key
            );
            for (const matchingOrder of matchingOrders) {
              await offlineStorage.delete(STORES.ORDERS, matchingOrder.id);
            }
          }
        } catch (cacheErr) {
          console.warn('⚠️ Post-sync cleanup failed (non-fatal):', cacheErr);
        }

        // NOTE: retailer pending_amount, visit productive status, and van stock
        // decrement are now handled atomically inside sync_order_with_items_v2.

        // Trigger visit status refresh events for UI
        if (data.visitId || enrichedOrder?.visit_id) {
          const visitId = data.visitId || enrichedOrder.visit_id;
          const retailerId = enrichedOrder?.retailer_id;

          console.log('✅ Order synced, dispatching visitStatusChanged event:', { visitId, retailerId });
          window.dispatchEvent(new CustomEvent('visitStatusChanged', {
            detail: {
              visitId,
              status: 'productive',
              retailerId,
              order: enrichedOrder
            }
          }));

          setTimeout(() => {
            const orderDate = enrichedOrder?.order_date || enrichedOrder?.created_at?.split('T')[0] || getTodayDateString();
            console.log('✅ Dispatching visitDataChanged for date:', orderDate);
            window.dispatchEvent(new CustomEvent('visitDataChanged', { detail: { date: orderDate } }));
          }, 1000);
        }

        break;
      }

        
      case 'UPDATE_ORDER':
        console.log('Syncing order update:', data);
        const { error: updateOrderError } = await supabase
          .from('orders')
          .update(data.updates)
          .eq('id', data.id);
        if (updateOrderError) throw updateOrderError;
        break;
        
      case 'CREATE_VISIT':
      case 'CHECK_IN':
        console.log('Syncing visit/check-in:', data);
        // Only include valid columns - explicitly exclude invalid fields like visit_type
        const visitInsertData: any = {};
        // Preserve client-generated id so retries are idempotent via upsert(onConflict:'id').
        // Legacy queue items (queue_version < 2) may lack an id — generate one now so we
        // still upsert cleanly instead of inserting a duplicate on retry.
        visitInsertData.id = data.id || crypto.randomUUID();
        if (data.user_id) visitInsertData.user_id = data.user_id;
        if (data.retailer_id) visitInsertData.retailer_id = data.retailer_id;
        if (data.planned_date) visitInsertData.planned_date = data.planned_date;
        if (data.status) visitInsertData.status = data.status;
        if (data.check_in_time) visitInsertData.check_in_time = data.check_in_time;
        if (data.check_in_location) visitInsertData.check_in_location = data.check_in_location;
        if (data.check_in_photo_url) visitInsertData.check_in_photo_url = data.check_in_photo_url;
        if (data.check_in_address) visitInsertData.check_in_address = data.check_in_address;
        if (data.location_match_in !== undefined) visitInsertData.location_match_in = data.location_match_in;
        if (data.skip_check_in_reason) visitInsertData.skip_check_in_reason = data.skip_check_in_reason;
        if (data.skip_check_in_time) visitInsertData.skip_check_in_time = data.skip_check_in_time;
        if (data.no_order_reason) visitInsertData.no_order_reason = data.no_order_reason;

        // Stamp the authenticated user if the offline payload's user_id is missing/stale,
        // so the RLS `user_id = auth.uid()` check holds.
        const { data: { user: authUser } } = await supabase.auth.getUser();
        if (authUser?.id) visitInsertData.user_id = visitInsertData.user_id || authUser.id;

        // A visit with no retailer can never pass RLS — quarantine instead of retrying forever.
        if (!visitInsertData.retailer_id) {
          const err: any = new Error('visit_missing_retailer');
          err.__forceFailed = true; err.__errorType = 'VALIDATION';
          throw err;
        }

        // If online, verify the retailer exists in the DB. If not, the paired retailer
        // hasn't synced yet — DEFER (throw a NETWORK-class error so it retries, never terminal),
        // rather than hard-failing RLS.
        if (navigator.onLine) {
          const { data: rExists } = await supabase.from('retailers')
            .select('id').eq('id', visitInsertData.retailer_id).maybeSingle();
          if (!rExists) {
            const err: any = new Error('retailer_not_synced_yet');
            err.__errorType = 'NETWORK';   // stays RETRYING; heals once the retailer syncs
            throw err;
          }
        }

        const { error: visitError } = await supabase
          .from('visits')
          .upsert(visitInsertData, { onConflict: 'id', ignoreDuplicates: false });
        if (visitError) throw visitError;
        break;


        
      case 'CHECK_OUT':
        console.log('Syncing check-out:', data);
        const { error: checkoutError } = await supabase
          .from('visits')
          .update({
            check_out_time: data.check_out_time,
            check_out_location: data.check_out_location,
            check_out_photo_url: data.check_out_photo_url,
            check_out_address: data.check_out_address,
            location_match_out: data.location_match_out,
            status: 'completed'
          })
          .eq('id', data.visit_id);
        if (checkoutError) throw checkoutError;
        break;
        
      case 'CREATE_VISIT_LOG':
        console.log('Syncing retailer visit log:', data);
        // Check if log already exists for this retailer/user/date to prevent duplicates
        const { data: existingLogs, error: checkLogError } = await supabase
          .from('retailer_visit_logs')
          .select('id')
          .eq('user_id', data.user_id)
          .eq('retailer_id', data.retailer_id)
          .eq('visit_date', data.visit_date)
          .limit(1);
        
        if (!checkLogError && existingLogs && existingLogs.length > 0) {
          console.log('⚠️ Visit log already exists, updating instead:', existingLogs[0].id);
          // Update existing log instead of creating duplicate
          await supabase
            .from('retailer_visit_logs')
            .update({
              end_time: data.end_time,
              time_spent_seconds: data.time_spent_seconds
            })
            .eq('id', existingLogs[0].id);
        } else {
          // Remove the offline-generated ID before inserting to let Supabase generate a new one
          const { id: offlineId, ...visitLogData } = data;
          const { error: visitLogError } = await supabase
            .from('retailer_visit_logs')
            .insert(visitLogData);
          if (visitLogError) throw visitLogError;
        }
        
        // Remove from offline storage after successful sync
        try {
          await offlineStorage.delete(STORES.RETAILER_VISIT_LOGS, data.id);
          console.log('✅ Removed synced visit log from offline storage');
        } catch (deleteError) {
          console.log('Note: Could not remove visit log from offline storage:', deleteError);
        }
        break;
        
      case 'UPDATE_VISIT_LOG':
        console.log('Syncing visit log update:', data);
        // CRITICAL: Use the end_time from the queued data (captured when action occurred)
        // NOT the current sync processing time
        const queuedEndTime = data.end_time;
        const queuedTimeSpent = data.time_spent_seconds;
        
        if (!queuedEndTime) {
          console.log('⚠️ No end_time in queued data, skipping');
          break;
        }
        
        // Find the existing log by user/retailer/date and update
        const { data: logsToUpdate, error: findLogError } = await supabase
          .from('retailer_visit_logs')
          .select('id, end_time')
          .eq('user_id', data.user_id)
          .eq('retailer_id', data.retailer_id)
          .eq('visit_date', data.visit_date)
          .order('start_time', { ascending: false })
          .limit(1);
        
        if (findLogError) throw findLogError;
        
        if (logsToUpdate && logsToUpdate.length > 0) {
          const existingEndTime = logsToUpdate[0].end_time;
          
          // Only update if our queued end_time is newer than what's in DB
          // This prevents older queue items from overwriting newer data
          if (!existingEndTime || new Date(queuedEndTime) > new Date(existingEndTime)) {
            const { error: updateLogError } = await supabase
              .from('retailer_visit_logs')
              .update({
                end_time: queuedEndTime,
                time_spent_seconds: queuedTimeSpent
              })
              .eq('id', logsToUpdate[0].id);
            if (updateLogError) throw updateLogError;
            console.log('✅ Visit log updated in database with queued timestamp:', queuedEndTime);
          } else {
            console.log('⏭️ Skipping update - DB has newer end_time than queued');
          }
        } else {
          console.log('⚠️ No existing log found to update, skipping');
        }
        break;
        
      case 'CREATE_STOCK':
        console.log('Syncing stock creation:', data);
        const { error: stockError } = await supabase
          .from('stock')
          .upsert(data, {
            onConflict: 'user_id,retailer_id,visit_id,product_id',
            ignoreDuplicates: false,
          });
        if (stockError) throw stockError;
        break;

        
      case 'UPDATE_STOCK':
        console.log('Syncing stock update:', data);
        const { error: updateStockError } = await supabase
          .from('stock')
          .update(data.updates)
          .eq('id', data.id);
        if (updateStockError) throw updateStockError;
        break;
        
      case 'CREATE_RETAILER':
        console.log('Syncing retailer creation:', data);
        // Handle both data formats: wrapped { retailer, tempId } or direct retailer object
        const retailerPayload = data.retailer || data;
        // Strip client-only fields before upload
        const retailerData = stripRetailerClientFields(retailerPayload);
        // Ensure a stable client id so retries upsert onto the same row.
        // Legacy payloads without an id fall back to a fresh UUID.
        if (!retailerData.id) retailerData.id = crypto.randomUUID();
        const { data: syncedRetailer, error: retailerError } = await supabase
          .from('retailers')
          // insert-or-IGNORE: a pre-existing row (common on retries / shared-coverage beats)
          // must NOT take the ON CONFLICT -> UPDATE path, because retailers_update's RLS USING
          // requires module_my_retailers/can_edit (no field profile has it) + auth.uid()=user_id
          // (false on coverage beats where user_id = beat owner). DO NOTHING on conflict avoids
          // that trap; the row already exists, so we treat it as synced.
          .upsert(retailerData, { onConflict: 'id', ignoreDuplicates: true })
          .select('id, phone')
          .maybeSingle();
        if (retailerError) throw retailerError;


        if (syncedRetailer?.id && syncedRetailer?.phone) {
          const { data: waResult, error: waError } = await supabase.functions.invoke('send-retailer-welcome-whatsapp', {
            body: { retailer_id: syncedRetailer.id }
          });

          if (waError) {
            console.warn('⚠️ Retailer synced, but WhatsApp welcome invoke failed:', waError);
          }
          if (waResult && waResult.success === false) {
            console.warn('⚠️ Retailer synced, but WhatsApp welcome was not sent:', waResult.error || waResult);
          }
        }
        
        // Clear the offline "pending sync" flag in the cache and notify the UI
        // so the "Pending sync" badge disappears immediately after sync succeeds.
        try {
          const cached: any = await offlineStorage.getById(STORES.RETAILERS, String(retailerData.id));
          if (cached && cached._pendingSync) {
            const { _pendingSync, ...cleaned } = cached;
            await offlineStorage.save(STORES.RETAILERS, cleaned);
          }
        } catch (e) {
          console.warn('Failed to clear _pendingSync flag on retailer cache:', e);
        }

        // Dispatch event to refresh retailer list
        window.dispatchEvent(new Event('retailerDataChanged'));
        window.dispatchEvent(new CustomEvent('retailerAdded', {
          detail: { retailer: { ...retailerData, _pendingSync: false } }
        }));
        console.log('✅ Retailer created successfully');
        break;
        
      case 'UPDATE_RETAILER':
        console.log('Syncing retailer update:', data);
        const { id: retailerId, updates, user_id } = data;
        const { error: updateRetailerError } = await supabase
          .from('retailers')
          .update(updates)
          .eq('id', retailerId)
          .eq('user_id', user_id);
        if (updateRetailerError) throw updateRetailerError;
        break;
        
      case 'CREATE_ATTENDANCE':
        console.log('Syncing attendance check-in:', data);
        const { data: syncedAttendance, error: attendanceError } = await supabase
          .from('attendance')
          .upsert(data, { onConflict: 'user_id,date', ignoreDuplicates: false })
          .select()
          .single();
        if (attendanceError) throw attendanceError;
        
        // Update offline storage with real database ID
        if (syncedAttendance) {
          await offlineStorage.save(STORES.ATTENDANCE, { 
            ...syncedAttendance, 
            cached_at: new Date().toISOString() 
          });
          console.log('✅ Attendance synced and cache updated with real ID');
        }
        break;

      case 'CREATE_COLLECTION': {
        console.log('Syncing retailer payment collection:', data);
        const collection = data?.collection || data;
        if (!collection?.id || !collection?.retailer_id || !collection?.amount) {
          throw new Error('CREATE_COLLECTION missing required fields (id/retailer_id/amount)');
        }
        const { error: collErr } = await (supabase as any)
          .from('retailer_payment_collections')
          .upsert(collection, { onConflict: 'id', ignoreDuplicates: false });
        if (collErr) throw collErr;
        if (data?.apply_fifo !== false) {
          const { error: fifoErr } = await (supabase as any).rpc('apply_retailer_payment_fifo', {
            p_retailer_id: collection.retailer_id,
            p_amount: collection.amount,
            p_collection_id: collection.id,
          });
          if (fifoErr) throw fifoErr;
        }
        break;
      }


      case 'CREATE_EXPENSE': {
        console.log('Syncing additional expense:', data);
        const { error: expenseError } = await supabase
          .from('additional_expenses')
          .upsert(data, { onConflict: 'id', ignoreDuplicates: false });
        if (expenseError) throw expenseError;
        break;
      }



        
      case 'UPDATE_ATTENDANCE':
        console.log('Syncing attendance check-out:', data);
        const { error: updateAttendanceError } = await supabase
          .from('attendance')
          .update(data.updates)
          .eq('id', data.id);
        if (updateAttendanceError) throw updateAttendanceError;
        break;
        
      case 'CREATE_BEAT':
        console.log('Syncing beat creation:', data);
        if (!data.id) data.id = crypto.randomUUID();
        const { error: beatError } = await supabase
          .from('beats')
          .upsert(data, { onConflict: 'id', ignoreDuplicates: false });
        if (beatError) throw beatError;
        break;
        
      case 'UPDATE_BEAT':
        console.log('Syncing beat update:', data);
        const { error: updateBeatError } = await supabase
          .from('beats')
          .update(data.updates)
          .eq('id', data.id);
        if (updateBeatError) throw updateBeatError;
        break;
        
      case 'CREATE_BEAT_PLAN':
        console.log('Syncing beat plan creation:', data);
        const { error: beatPlanError } = await supabase
          .from('beat_plans')
          .upsert(data, {
            onConflict: 'user_id,plan_date,beat_id',
            ignoreDuplicates: false,
          });
        if (beatPlanError) throw beatPlanError;
        break;

        
      case 'DELETE_RETAILER': {
        console.log('Syncing retailer deletion (via safe guard):', data);
        const { deactivateOrDeleteRetailer } = await import('@/utils/safeRetailerBeatDelete');
        const res = await deactivateOrDeleteRetailer(data.id);
        if (res.action === 'failed') throw new Error(res.error || 'Retailer delete/deactivate failed');
        break;
      }

      case 'DELETE_BEAT': {
        console.log('Syncing beat deletion (via safe guard):', data);
        const { deactivateOrDeleteBeat, resolveBeatTextId } = await import('@/utils/safeRetailerBeatDelete');
        // Queue historically stored uuid `id`; guard needs text `beat_id`.
        const textId = (data as any).beat_id || (await resolveBeatTextId(data.id)) || data.id;
        const res = await deactivateOrDeleteBeat(textId);
        if (res.action === 'failed') throw new Error(res.error || 'Beat delete/deactivate failed');
        break;
      }
        
      case 'UPDATE_BEAT_PLAN':
        console.log('Syncing beat plan update:', data);
        const { error: updateBeatPlanError } = await supabase
          .from('beat_plans')
          .update(data.updates)
          .eq('id', data.id);
        if (updateBeatPlanError) throw updateBeatPlanError;
        break;
        
      case 'NO_ORDER':
        console.log('Syncing no order visit:', data);
        const { error: noOrderError } = await supabase
          .from('visits')
          .update({
            status: 'no_order',
            no_order_reason: data.reason,
            notes: data.notes,
            visit_date: data.visit_date
          })
          .eq('id', data.visit_id);
        if (noOrderError) throw noOrderError;
        break;
        
      case 'CREATE_COMPETITION_DATA':
        console.log('Syncing competition data:', data);
        if (!data.id) data.id = crypto.randomUUID();
        const { error: competitionError } = await supabase
          .from('competition_data')
          .upsert(data, { onConflict: 'id', ignoreDuplicates: false });

        if (competitionError) throw competitionError;
        break;
        
      case 'CREATE_RETURN_STOCK':
        console.log('Syncing return stock:', data);
        // Return stock is typically part of orders table or a separate returns table
        // Update this based on your schema
        const returnEnriched = await enrichWithBeatSnapshots({ ...data, order_type: 'return' });
        const { error: returnStockError } = await supabase
          .from('orders')
          .insert(returnEnriched);
        if (returnStockError) throw returnStockError;

        break;
        
      case 'SEND_INVOICE':
        console.log('Syncing invoice send:', data);
        try {
          // Convert base64 back to blob
          const base64Data = data.invoiceBlob.split(',')[1];
          const binaryString = atob(base64Data);
          const bytes = new Uint8Array(binaryString.length);
          for (let i = 0; i < binaryString.length; i++) {
            bytes[i] = binaryString.charCodeAt(i);
          }
          const blob = new Blob([bytes], { type: 'application/pdf' });
          
          const fileName = data.fileName;
          
          // Upload to storage
          const { data: uploadData, error: uploadError } = await supabase.storage
            .from('invoices')
            .upload(await invoiceFilePath(fileName), blob, {
              contentType: 'application/pdf',
              upsert: true
            });

          if (uploadError) throw uploadError;

          if (uploadData) {
            // Get public URL
            const { data: { publicUrl } } = await supabase.storage
              .from('invoices')
              .getPublicUrl(uploadData.path);

            // Send via edge function
            const { error: fnError } = await supabase.functions.invoke('send-invoice-whatsapp', {
              body: {
                invoiceId: data.orderId,
                customerPhone: data.customerPhone,
                pdfUrl: publicUrl,
                invoiceNumber: data.invoiceNumber
              }
            });

            if (fnError) throw fnError;
            console.log('✅ Invoice sent during sync');
          }
        } catch (invoiceError) {
          console.error('Failed to send invoice during sync:', invoiceError);
          throw invoiceError;
        }
        break;
        
      case 'UPLOAD_PAYMENT_PROOF':
        console.log('Syncing payment proof upload:', data);
        try {
          // Convert base64 back to blob
          const base64Data = data.blobBase64.split(',')[1];
          const binaryString = atob(base64Data);
          const bytes = new Uint8Array(binaryString.length);
          for (let i = 0; i < binaryString.length; i++) {
            bytes[i] = binaryString.charCodeAt(i);
          }
          const blob = new Blob([bytes], { type: 'image/jpeg' });
          
          // Upload the blob to Supabase storage
          const { data: uploadData, error: uploadError } = await supabase.storage
            .from('expense-bills')
            .upload(data.fileName, blob, {
              contentType: 'image/jpeg',
              upsert: true
            });

          if (uploadError) throw uploadError;

          // Get public URL
          const { data: { publicUrl } } = await supabase.storage
            .from('expense-bills')
            .getPublicUrl(data.fileName);

          console.log(`✅ Payment proof uploaded: ${publicUrl}`);
          
          // Note: The order was already submitted with null payment_proof_url
          // If needed, we could update the order here with the new URL
          // But for now, the proof is uploaded and available in storage
        } catch (uploadError) {
          console.error('Failed to upload payment proof:', uploadError);
          throw uploadError;
        }
        break;
        
      case 'VAN_STOCK_SYNC': {
        const stockDate = data?.stockDate || data?.stock_date || getTodayDateString();
        const ok = await syncOrdersToVanStock(stockDate, data?.userId);
        if (!ok) {
          console.warn('[Sync] VAN_STOCK_SYNC soft skip — syncOrdersToVanStock returned false (non-applicable or transient); not throwing');
          break;
        }
        break;
      }

      default:
        console.warn('Unknown sync action, keeping in queue:', action);
        throw new Error(`Unknown sync action: ${action}`);
    }
  };

  // Save data with offline support
  const saveWithOfflineSupport = useCallback(async (
    storeName: string, 
    data: any, 
    syncAction?: string
  ) => {
    try {
      // Always save to IndexedDB first
      await offlineStorage.save(storeName, data);
      
      // If online, try to sync to server
      if (connectivityStatus === 'online' && syncAction) {
        try {
          await processSyncItem({ action: syncAction, data });
        } catch (error) {
          // If server sync fails, add to sync queue
          await offlineStorage.addToSyncQueue(syncAction, data);
          toast({
            title: "Saved Offline",
            description: "Changes will sync when online",
          });
        }
      } else if (syncAction) {
        // If offline, add to sync queue
        await offlineStorage.addToSyncQueue(syncAction, data);
        toast({
          title: "Saved Offline",
          description: "Changes queued for sync",
        });
      }
    } catch (error) {
      console.error('Error saving with offline support:', error);
      throw error;
    }
  }, [connectivityStatus]);

  // Auto-sync when connectivity is restored, periodic retry, and cleanup old data
  useEffect(() => {
    if (connectivityStatus === 'online') {
      // Trigger sync immediately when online
      console.log('🌐 Internet connected - starting immediate sync...');
      processSyncQueue();
      
      // Retry sync multiple times to ensure all items are processed
      const retryTimeouts = [
        setTimeout(() => {
          console.log('🔄 Running follow-up sync check (3s)...');
          processSyncQueue();
        }, 3000),
        setTimeout(() => {
          console.log('🔄 Running follow-up sync check (10s)...');
          processSyncQueue();
        }, 10000),
        setTimeout(() => {
          console.log('🔄 Running follow-up sync check (30s)...');
          processSyncQueue();
        }, 30000),
      ];
      
      // PERIODIC SYNC: Retry every 60s to catch any queued items that failed earlier
      const periodicSyncInterval = setInterval(() => {
        console.log('⏰ Periodic sync check (60s)...');
        processSyncQueue();
      }, 60000);
      
      // Also sync when app becomes visible (user switches back to app)
      const handleVisibilityChange = () => {
        if (document.visibilityState === 'visible' && connectivityStatus === 'online') {
          console.log('👁️ App became visible - triggering sync...');
          processSyncQueue();
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);
      
      // Sync on focus (browser tab focused)
      const handleFocus = () => {
        if (connectivityStatus === 'online') {
          console.log('🎯 Window focused - triggering sync...');
          processSyncQueue();
        }
      };
      window.addEventListener('focus', handleFocus);
      
      // REMOVED: cleanup timeout that called deleteOldSyncedItems
      // Sync queue items now persist until successfully synced and verified
      
      return () => {
        retryTimeouts.forEach(clearTimeout);
        clearInterval(periodicSyncInterval);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        window.removeEventListener('focus', handleFocus);
      };
    }
  }, [connectivityStatus, processSyncQueue]);

  return {
    connectivityStatus,
    saveWithOfflineSupport,
    processSyncQueue,
    isOnline: connectivityStatus === 'online',
    isOffline: connectivityStatus === 'offline',
    isUnknown: connectivityStatus === 'unknown'
  };
}