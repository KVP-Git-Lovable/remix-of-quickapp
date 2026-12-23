import { useDeferredValue, useEffect, useMemo, useState, useCallback, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { CompactMultiUserSelector } from "@/components/CompactMultiUserSelector";
import { useSubordinates } from "@/hooks/useSubordinates";
import { usePermissions } from "@/hooks/usePermissions";
import { RetailerDuplicatesPanel } from "@/components/retailer/RetailerDuplicatesPanel";
import { offlineStorage, STORES } from "@/lib/offlineStorage";
import { buildRetailerIndex, filterRetailersIndexed, getUniqueValues, clearRetailerIndex } from "@/lib/retailerIndex";
import { shouldSuppressError } from "@/utils/offlineErrorHandler";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Plus, Search, Pencil, Trash2, Calendar, Users, Check, ShoppingCart, Phone, CheckCircle2, CreditCard, Download } from "lucide-react";
import { RetailerExportDialog } from "@/components/RetailerExportDialog";
import { usePagination } from "@/hooks/usePagination";
import { PaginationControls } from "@/components/ui/PaginationControls";
import { VoiceSearchButton } from "@/components/VoiceSearchButton";
import { Checkbox } from "@/components/ui/checkbox";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { toast } from "@/hooks/use-toast";
import { Layout } from "@/components/Layout";
import { AddRetailerToVisitModal } from "@/components/AddRetailerToVisitModal";
import { MassRetailerEditModal } from "@/components/MassRetailerEditModal";
import { RetailerDetailModal } from "@/components/RetailerDetailModal";
import { BulkImportRetailersModal } from "@/components/BulkImportRetailersModal";
import { RetailerAnalytics } from "@/components/RetailerAnalytics";
import { CreditScoreDisplay } from "@/components/CreditScoreDisplay";
import { VirtualizedRetailerTable } from "@/components/VirtualizedRetailerTable";
import { moveToRecycleBin } from "@/utils/recycleBinUtils";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { useDeleteConfirm } from "@/hooks/useDeleteConfirm";
import { RetailersSkeleton } from "@/components/home/RetailersSkeleton";
import { useOOBConfig } from "@/hooks/useOOBConfig";
import { useTodaysBeatIds } from "@/hooks/useTodaysBeatIds";
import { useMyTerritoryIds } from "@/hooks/useMyTerritoryIds";
import { setOutOfBeatContext, clearOutOfBeatContext } from "@/lib/outOfBeatContext";
import { Textarea } from "@/components/ui/textarea";
import { AlertTriangle, MapPin } from "lucide-react";
import { RetailerInsightLine } from "@/components/RetailerInsightLine";
import { useRetailerInsights } from "@/hooks/useRetailerInsights";



interface Retailer {
  id: string;
  name: string;
  address: string;
  phone: string | null;
  category: string | null;
  priority: string | null;
  status: string | null;
  beat_id: string;
  beat_name?: string | null;
  territory_id?: string | null;
  created_at: string;
  last_visit_date?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  order_value?: number | null;
  notes?: string | null;
  parent_type?: string | null;
  parent_name?: string | null;
  location_tag?: string | null;
  retail_type?: string | null;
  potential?: string | null;
  competitors?: string[] | null;
  entity_type?: string | null;
  gst_number?: string | null;
  photo_url?: string | null;
  verified?: boolean;
  user_id?: string;
  owner_name?: string;
  duplicate_risk_score?: number | null;
}

/**
 * The list renders 27 of the retailers table's 72 columns, but every fetch used
 * select('*'). On production that is ~5,351 retailers for a manager viewing all
 * subordinates, and PostgREST repeats each column NAME on every row — so the
 * unused 45 columns cost both bytes and keys on a field connection.
 * Measured on production: 492 -> 321 bytes per row before JSON key overhead.
 *
 * Keep this in sync with the Retailer interface above. beat_name and owner_name
 * are derived after fetch, not columns, so they are deliberately absent.
 */
const RETAILER_LIST_COLUMNS = [
  'id', 'name', 'address', 'phone', 'category', 'priority', 'status',
  'beat_id', 'territory_id', 'created_at', 'last_visit_date',
  'latitude', 'longitude', 'order_value', 'notes',
  'parent_type', 'parent_name', 'location_tag', 'retail_type', 'potential',
  'competitors', 'entity_type', 'gst_number', 'photo_url', 'verified',
  'user_id', 'duplicate_risk_score',
].join(',');

/**
 * A shared beat can hold ~200 retailers today, but the query had no bound at
 * all. Cap it so one unusually large beat cannot stall the whole page.
 */
const SHARED_BEAT_RETAILER_CAP = 2000;

export const MyRetailers = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { can } = usePermissions();
  /* Profile-driven, two levels, both re-checked on the server:
       action_retailer_merge  read -> may see the duplicate list
                              edit -> may actually merge
     Seeing duplicates among shops you can already see is not privileged, so
     read on the retailer module is accepted as well; merging never is. */
  const canSeeDuplicates =
    can("action_retailer_merge", "read") ||
    can("module_my_retailers", "read") ||
    can("module_all_retailers", "read");
  const canMergeRetailers = can("action_retailer_merge", "edit");
  const [showDuplicates, setShowDuplicates] = useState(false);
  /* The card used to count duplicate_risk_score >= 70 off the rows this page had
     loaded, while the list below ran the real matcher -- so the card said 6 and
     the list said 46. Both read get_retailer_duplicate_groups now. */
  const [dupGroupCount, setDupGroupCount] = useState<number | null>(null);

  // Hierarchical user filter - multi-select
  const { isManager, subordinates, subordinateIds } = useSubordinates();
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);

  // On-behalf ordering gate — shows/hides the "place order" affordance when viewing another user
  const isViewingOther =
    !!user && selectedUserIds.length === 1 && selectedUserIds[0] !== user.id;
  const canPlaceForOther = can('order_on_behalf', 'create');
  const canPlaceOrderForRow = (row: Retailer) =>
    !isViewingOther || (canPlaceForOther && row.user_id !== user?.id);

  // Out-of-beat ordering — gated by operations_config + permission
  const { data: oobCfg } = useOOBConfig();
  const canOOB = can('order_out_of_beat', 'create');
  const canOOBAll = can('order_out_of_beat', 'view_all');
  const oobEnabled = !!oobCfg?.oob_enabled && canOOB;
  const oobVisibility = oobCfg?.oob_visibility ?? 'beat';
  const isSelfView = !!user && selectedUserIds.length === 1 && selectedUserIds[0] === user.id;
  const { data: todaysBeatIds } = useTodaysBeatIds();
  const { data: myTerritoryIds } = useMyTerritoryIds();

  // OOB place-order dialog state
  const [oobDialogOpen, setOobDialogOpen] = useState(false);
  const [oobDialogRetailer, setOobDialogRetailer] = useState<Retailer | null>(null);
  const [oobReason, setOobReason] = useState('');
  const [oobGps, setOobGps] = useState<{ lat: number; lng: number } | null>(null);
  const [oobGpsCapturing, setOobGpsCapturing] = useState(false);

  const isInTodaysBeat = useCallback((beatId?: string | null) => {
    if (!beatId) return false;
    return !!todaysBeatIds && todaysBeatIds.has(beatId);
  }, [todaysBeatIds]);
  
  // Track if initial data load is complete (prevents flickering)
  const [initialLoadComplete, setInitialLoadComplete] = useState(false);
  const [loading, setLoading] = useState(false);
  // The list could not be loaded and nothing is stored on this device: that
  // is not the same as "this user has no retailers".
  const [loadFailed, setLoadFailed] = useState(false);
  const [isUserChanging, setIsUserChanging] = useState(false); // Track user selection changes
  const [retailers, setRetailers] = useState<Retailer[]>([]);
  
  // Ref to prevent duplicate API calls
  const loadingRef = useRef(false);
  const lastLoadedUserIdsRef = useRef<string>('');
  
  // Initialize with current user when available (only once)
  const userInitializedRef = useRef(false);
  useEffect(() => {
    if (user?.id && !userInitializedRef.current) {
      userInitializedRef.current = true;
      setSelectedUserIds([user.id]);
    }
  }, [user?.id]);
  
  // Map of user IDs to names for owner column display - memoized with stable reference
  const userNameMap = useMemo(() => {
    const map: Record<string, string> = {};
    if (user) {
      map[user.id] = 'Me';
    }
    subordinates.forEach(sub => {
      map[sub.subordinate_user_id] = sub.full_name;
    });
    return map;
  }, [user?.id, subordinates]);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [potentialFilter, setPotentialFilter] = useState<string | undefined>();
  const [categoryFilter, setCategoryFilter] = useState<string | undefined>();
  const [retailTypeFilter, setRetailTypeFilter] = useState<string | undefined>();
  const [beatFilter, setBeatFilter] = useState<string | undefined>();
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'assigned' | 'unassigned' | 'shared'>('all');

  const [beatDialogOpen, setBeatDialogOpen] = useState(false);
  const [selectedRetailer, setSelectedRetailer] = useState<Retailer | null>(null);
  const [existingBeat, setExistingBeat] = useState<string | undefined>();
  const [newBeat, setNewBeat] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [newForm, setNewForm] = useState({
    name: "",
    phone: "",
    address: "",
    entity_type: "retailer",
    beat_id: ""
  });

  const location = useLocation();
  type EditForm = {
    id: string;
    name: string;
    phone: string;
    address: string;
    category: string | null;
    priority: string | null;
    status: string | null;
    notes: string | null;
    parent_type: string | null;
    parent_name: string | null;
    location_tag: string | null;
    retail_type: string | null;
    potential: string | null;
    competitorsString?: string;
  };
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editForm, setEditForm] = useState<EditForm | null>(null);
  const [expandedAddress, setExpandedAddress] = useState<string | null>(null);
  const [expandedBeat, setExpandedBeat] = useState<string | null>(null);
  
  // New state for enhanced functionality
  const [addToVisitModalOpen, setAddToVisitModalOpen] = useState(false);
  const [massEditModalOpen, setMassEditModalOpen] = useState(false);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [bulkImportModalOpen, setBulkImportModalOpen] = useState(false);
  const [analyticsModalOpen, setAnalyticsModalOpen] = useState(false);
  const [selectedRetailerForVisit, setSelectedRetailerForVisit] = useState<Retailer | null>(null);
  const [selectedRetailerForDetail, setSelectedRetailerForDetail] = useState<Retailer | null>(null);
  const [selectedRetailerForAnalytics, setSelectedRetailerForAnalytics] = useState<Retailer | null>(null);
  const [selectedRetailerIds, setSelectedRetailerIds] = useState<string[]>([]);
  
  // Delete confirmation dialog state
  const { isOpen: isDeleteOpen, itemId: deleteItemId, itemName: deleteItemName, openDeleteDialog, closeDeleteDialog, setOpen: setDeleteOpen } = useDeleteConfirm();
  const [isBulkDelete, setIsBulkDelete] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  useEffect(() => {
    document.title = "My Retailers | Manage and Assign Beats";
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute("content", "My Retailers: search, filter, and assign retailers to beats.");
    const link = document.createElement("link");
    link.rel = "canonical";
    link.href = `${window.location.origin}/my-retailers`;
    document.head.appendChild(link);
    return () => {
      document.head.removeChild(link);
    };
  }, []);


  // Pagination state for loading retailers in batches
  const [loadingProgress, setLoadingProgress] = useState<string>('');
  const PAGE_SIZE = 500; // Load 500 retailers at a time
  
  const loadRetailers = useCallback(async (userIds: string[]) => {
    if (!user) return;
    if (userIds.length === 0) {
      // Don't clear data, just mark as loaded
      if (!initialLoadComplete) setInitialLoadComplete(true);
      return;
    }
    
    // Prevent duplicate calls for the same user selection
    const userIdsKey = userIds.sort().join(',');
    if (loadingRef.current && lastLoadedUserIdsRef.current === userIdsKey) {
      return;
    }
    
    loadingRef.current = true;
    lastLoadedUserIdsRef.current = userIdsKey;
    setLoading(true);
    setLoadFailed(false);
    setLoadingProgress('Loading...');
    // Set when the online attempt was made and did not succeed.
    let onlineAttemptFailed = false;
    
    try {
      // Check if we're online before attempting network fetch
      if (navigator.onLine) {
        try {
          console.log('🔄 Fetching retailers from database for users:', userIds.length);
          setLoadingProgress('Loading retailers...');

          // The whole online attempt races a timeout: navigator.onLine only
          // detects a hard disconnect, not a slow connection, so without this
          // a bad connection used to run the full sequence of round trips
          // below to completion before ever falling back to cache — slower
          // than being fully offline, which skips straight to the cache read.
          const fetchAllRetailers = async () => {
            // Part 1: owned retailers, paginated. Get the count first (one
            // cheap request) so every page can be requested in parallel
            // instead of one at a time — on a slow link each sequential page
            // used to pay its own full round trip.
            const { count, error: countError } = await supabase
              .from("retailers")
              .select('id', { count: 'exact', head: true })
              .in("user_id", userIds);
            if (countError) throw countError;

            const totalPages = count ? Math.ceil(count / PAGE_SIZE) : 0;
            const pagePromises = Array.from({ length: totalPages }, (_, page) => {
              const from = page * PAGE_SIZE;
              const to = from + PAGE_SIZE - 1;
              return supabase
                .from("retailers")
                .select(RETAILER_LIST_COLUMNS)
                .in("user_id", userIds)
                .order("name")
                .range(from, to);
            });

            // Part 2 & 3 are independent of Part 1 and of each other — run
            // all three concurrently instead of chaining them.
            const sharedBeatPromise = (async () => {
              try {
                const nowIso = new Date().toISOString();
                const { data: sharedAccess } = await supabase
                  .from('beat_user_access')
                  .select('beat_id')
                  .eq('user_id', user.id)
                  .eq('is_active', true)
                  .or(`effective_to.is.null,effective_to.gt.${nowIso}`);
                const sharedBeatIds = Array.from(
                  new Set((sharedAccess || []).map((a: any) => a.beat_id).filter(Boolean))
                );
                if (sharedBeatIds.length === 0) return [];
                const { data } = await supabase
                  .from('retailers')
                  .select(RETAILER_LIST_COLUMNS)
                  .in('beat_id', sharedBeatIds)
                  .order('name')
                  .limit(SHARED_BEAT_RETAILER_CAP);
                return data || [];
              } catch (sharedErr) {
                console.warn('Shared beat retailers fetch failed (non-fatal):', sharedErr);
                return [];
              }
            })();

            // 'territory' → include retailers in user's territories
            // 'all' → search-driven; see search effect below
            const oobTerritoryPromise = (async () => {
              try {
                if (!(oobEnabled && isSelfView && (oobVisibility === 'territory' || oobVisibility === 'all'))) {
                  return [];
                }
                const terrIds = myTerritoryIds || [];
                if (terrIds.length === 0) return [];
                const { data } = await supabase
                  .from('retailers')
                  .select(RETAILER_LIST_COLUMNS)
                  .in('territory_id', terrIds as any)
                  .order('name')
                  .limit(2000);
                return data || [];
              } catch (oobErr) {
                console.warn('OOB territory fetch failed (non-fatal):', oobErr);
                return [];
              }
            })();

            const [pageResults, sharedBeatRetailers, territoryRetailers] = await Promise.all([
              Promise.all(pagePromises),
              sharedBeatPromise,
              oobTerritoryPromise,
            ]);

            let allRetailers: any[] = [];
            for (const { data, error } of pageResults) {
              if (error) throw error;
              if (data) allRetailers.push(...data);
            }

            if (sharedBeatRetailers.length > 0 || territoryRetailers.length > 0) {
              const map = new Map<string, any>();
              [...allRetailers, ...sharedBeatRetailers, ...territoryRetailers].forEach(r => map.set(r.id, r));
              allRetailers = Array.from(map.values());
            }

            return allRetailers;
          };

          const NETWORK_TIMEOUT_MS = 8000;
          const fetching = fetchAllRetailers();
          // If the time limit wins the race, a later failure of the fetch must not go unhandled.
          fetching.catch(() => undefined);
          let allRetailers: Awaited<typeof fetching>;
          try {
            allRetailers = await Promise.race([
              fetching,
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('Retailer fetch timed out — connection too slow')), NETWORK_TIMEOUT_MS)
              ),
            ]);
          } catch (slowOrFailed) {
            // The time limit exists so that a slow connection shows what is
            // stored on the device instead of a long wait. With nothing stored
            // (a new device, a first sign-in) there is nothing to show: wait
            // for the slow answer rather than tell the user they have no
            // retailers. A real failure of the fetch still ends up below.
            const stored = (await offlineStorage.getAll(STORES.RETAILERS)).filter((r) => userIds.includes((r as { user_id?: string }).user_id ?? ''));
            if (stored.length > 0) throw slowOrFailed;
            setLoadingProgress('Slow connection, still loading...');
            allRetailers = await fetching;
          }

          console.log('✅ Fetched total retailers:', allRetailers.length);

          // Process and set all data at once (prevents flickering)
          setLoadingProgress('Processing...');
          await new Promise(resolve => setTimeout(resolve, 0));

          // beat_name isn't a column on retailers (retailers.beat_id is the
          // beats.beat_id slug, not a name) -- it has to be joined in here.
          // This lookup was missing entirely, so every row's beat name fell
          // through formatBeatName's slug fallback and rendered blank.
          const distinctBeatIds = Array.from(
            new Set(allRetailers.map(r => r.beat_id).filter((id): id is string => !!id && id !== 'unassigned'))
          );
          let beatNameMap: Record<string, string> = {};
          if (distinctBeatIds.length > 0) {
            const { data: beatRows } = await supabase
              .from('beats')
              .select('beat_id, beat_name')
              .in('beat_id', distinctBeatIds);
            beatNameMap = Object.fromEntries((beatRows || []).map(b => [b.beat_id, b.beat_name]));
          }

          const withOwners = allRetailers.map(r => ({
            ...r,
            owner_name: userNameMap[r.user_id] || 'Unknown',
            beat_name: beatNameMap[r.beat_id] || r.beat_name
          }));

          const sorted = [...withOwners].sort((a, b) => a.name.localeCompare(b.name));

          // Set data in one atomic update
          setRetailers(sorted);

          // Build index after data is set
          buildRetailerIndex(sorted);

          // Update cache in background (don't await). Cache the enriched rows,
          // not the raw fetch -- otherwise beat_name never reaches the offline
          // fallback path below, which reads straight from this cache.
          offlineStorage.mergeData(STORES.RETAILERS, withOwners as any).catch(console.error);

          setLoadingProgress('');
          setLoading(false);
          setIsUserChanging(false);
          setInitialLoadComplete(true);
          loadingRef.current = false;
          return;
        } catch (networkError: any) {
          onlineAttemptFailed = true;
          console.log('Network fetch failed, falling back to cache:', networkError.message);
        }
      }
      
      // Fallback to cache if offline or network failed
      setLoadingProgress('Loading from cache...');
      console.log('📦 Loading retailers from cache for users:', userIds.length);
      let cachedRetailers: any[] = await offlineStorage.getAll(STORES.RETAILERS);
      
      // Filter cache by selected user IDs
      cachedRetailers = cachedRetailers.filter((r: any) => userIds.includes(r.user_id));
      
      if (cachedRetailers.length > 0) {
        console.log('✅ Displaying cached retailers:', cachedRetailers.length);
        
        const withOwners = cachedRetailers.map(r => ({
          ...r,
          owner_name: userNameMap[r.user_id] || 'Unknown'
        }));
        const sorted = withOwners.sort((a, b) => a.name.localeCompare(b.name));
        
        // Set data in one atomic update
        setRetailers(sorted);
        buildRetailerIndex(sorted);
      } else if (onlineAttemptFailed || !navigator.onLine) {
        // Nothing from the server and nothing stored here: say so, and offer
        // another try, instead of "no retailers assigned".
        setLoadFailed(true);
      }
      
      setLoadingProgress('');
    } catch (error: any) {
      console.error('Error loading retailers:', error);
      setLoadingProgress('');
    } finally {
      setLoading(false);
      setIsUserChanging(false);
      setInitialLoadComplete(true);
      loadingRef.current = false;
    }
  }, [user, oobEnabled, isSelfView, oobVisibility, myTerritoryIds]);
  
  // Stable ref for loadRetailers to avoid dependency issues
  const loadRetailersRef = useRef(loadRetailers);
  useEffect(() => {
    loadRetailersRef.current = loadRetailers;
  }, [loadRetailers]);
  
  // Wrapper function that uses current selectedUserIds - for use in callbacks
  const refreshRetailers = useCallback(() => {
    loadRetailersRef.current(selectedUserIds);
  }, [selectedUserIds]);

  // OOB visibility='all' — search-driven merge (online only).
  // When the user types ≥3 chars and view is self, look up matching retailers
  // from the whole master (RLS gates to OOB scope) and merge into local state.
  const oobAllOnline = oobEnabled && isSelfView && oobVisibility === 'all' && canOOBAll;
  useEffect(() => {
    if (!oobAllOnline) return;
    if (!navigator.onLine) return;
    const q = deferredSearch.trim();
    if (q.length < 3) return;
    let cancelled = false;
    (async () => {
      try {
        const like = `%${q.replace(/[%_]/g, '')}%`;
        const { data } = await supabase
          .from('retailers')
          .select(RETAILER_LIST_COLUMNS)
          .or(`name.ilike.${like},phone.ilike.${like}`)
          .limit(50);
        if (cancelled || !data || data.length === 0) return;

        const searchBeatIds = Array.from(
          new Set(data.map((r: any) => r.beat_id).filter((id): id is string => !!id && id !== 'unassigned'))
        );
        let searchBeatNameMap: Record<string, string> = {};
        if (searchBeatIds.length > 0) {
          const { data: beatRows } = await supabase
            .from('beats')
            .select('beat_id, beat_name')
            .in('beat_id', searchBeatIds);
          searchBeatNameMap = Object.fromEntries((beatRows || []).map(b => [b.beat_id, b.beat_name]));
        }
        if (cancelled) return;

        setRetailers(prev => {
          const map = new Map<string, any>();
          prev.forEach(r => map.set(r.id, r));
          data.forEach((r: any) => {
            if (!map.has(r.id)) {
              map.set(r.id, {
                ...r,
                owner_name: userNameMap[r.user_id] || 'Other',
                beat_name: searchBeatNameMap[r.beat_id] || r.beat_name,
              });
            }
          });
          const merged = Array.from(map.values());
          buildRetailerIndex(merged);
          return merged as Retailer[];
        });
      } catch (e) {
        console.warn('OOB all-search fetch failed:', e);
      }
    })();
    return () => { cancelled = true; };
  }, [oobAllOnline, deferredSearch, userNameMap]);


  // Debounce the loadRetailers call to prevent rapid firing
  const loadRetailersTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  // Track previous user IDs to detect user changes
  const prevUserIdsRef = useRef<string>('');
  
  // Track if we've done initial load
  const hasLoadedRef = useRef(false);
  
  useEffect(() => {
    // Clear any pending timeout
    if (loadRetailersTimeoutRef.current) {
      clearTimeout(loadRetailersTimeoutRef.current);
    }
    
    if (user && selectedUserIds.length > 0) {
      const currentUserIdsKey = selectedUserIds.sort().join(',');
      
      // Skip if already loaded for same users
      if (hasLoadedRef.current && lastLoadedUserIdsRef.current === currentUserIdsKey) {
        return;
      }
      
      const isChangingUsers = prevUserIdsRef.current !== '' && prevUserIdsRef.current !== currentUserIdsKey;
      
      if (isChangingUsers) {
        // Mark that we're changing users - this prevents flicker
        setIsUserChanging(true);
      } else if (retailers.length === 0 && !hasLoadedRef.current) {
        // Only show loading for initial load when no data
        setLoading(true);
      }
      
      prevUserIdsRef.current = currentUserIdsKey;
      hasLoadedRef.current = true;
      
      // Debounce the actual data load by 100ms to prevent rapid firing
      loadRetailersTimeoutRef.current = setTimeout(() => {
        loadRetailersRef.current(selectedUserIds);
      }, 100);
    }
    
    // Cleanup on unmount only
    return () => {
      if (loadRetailersTimeoutRef.current) {
        clearTimeout(loadRetailersTimeoutRef.current);
      }
    };
  }, [user, selectedUserIds]); // Removed loadRetailers and initialLoadComplete from deps
  
  // Cleanup index only on unmount
  useEffect(() => {
    return () => {
      clearRetailerIndex();
    };
  }, []);

  // Use index for fast filter dropdown values
  const categories = useMemo(() => {
    const indexed = getUniqueValues('category');
    if (indexed.length > 0) return indexed;
    return [...new Set(retailers.map(r => r.category).filter(Boolean))].sort() as string[];
  }, [retailers]);
  
  const retailTypes = useMemo(() => {
    const indexed = getUniqueValues('retailType');
    if (indexed.length > 0) return indexed;
    return [...new Set(retailers.map(r => r.retail_type).filter(Boolean))].sort() as string[];
  }, [retailers]);

  // Use indexed filtering for 10x faster search with large datasets
  const filtered = useMemo((): Retailer[] => {
    // Try indexed search first (O(1) lookups)
    const indexedResults = filterRetailersIndexed<Retailer>({
      searchQuery: deferredSearch.trim() || undefined,
      beatId: beatFilter || undefined,
      category: categoryFilter || undefined,
      potential: potentialFilter || undefined,
      retailType: retailTypeFilter || undefined,
    });

    let results: Retailer[];
    if (indexedResults.length > 0 || (deferredSearch || beatFilter || categoryFilter || potentialFilter || retailTypeFilter)) {
      results = indexedResults.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      results = retailers;
    }

    if (statusFilter === 'active') return results.filter(r => (r.status || '').toLowerCase() !== 'inactive');
    if (statusFilter === 'inactive') return results.filter(r => (r.status || '').toLowerCase() === 'inactive');
    if (statusFilter === 'assigned') return results.filter(r => r.beat_id && r.beat_id !== 'unassigned' && r.beat_id.trim() !== '');
    if (statusFilter === 'unassigned') return results.filter(r => !r.beat_id || r.beat_id === 'unassigned' || r.beat_id.trim() === '');
    if (statusFilter === 'shared') return results.filter(r => user && r.user_id && r.user_id !== user.id);
    return results;
  }, [retailers, deferredSearch, potentialFilter, categoryFilter, retailTypeFilter, beatFilter, statusFilter, user]);

  // Pagination - 10 items per page
  const {
    currentPage,
    totalPages,
    paginatedItems: paginatedRetailers,
    goToPage,
    nextPage,
    prevPage,
    startIndex,
    endIndex,
    totalItems,
    hasNextPage,
    hasPrevPage,
  } = usePagination(filtered, { pageSize: 10 });

  const retailerInsights = useRetailerInsights(paginatedRetailers);

  // Helper: a stored value like "beat_1781174542723_t9guh0881" is a raw beat_id slug, not a real name
  const isBeatSlug = (s?: string | null) => !!s && /^beat_\d+_[a-z0-9]+$/i.test(s);
  const formatBeatName = (r: { beat_name?: string | null; beat_id?: string | null }) => {
    if (r.beat_name && !isBeatSlug(r.beat_name)) return r.beat_name;
    if (r.beat_id && !isBeatSlug(r.beat_id) && r.beat_id !== 'unassigned' && r.beat_id.trim() !== '') {
      return r.beat_id;
    }
    return 'Unassigned';
  };

  const beats = useMemo(() => {
    // Create a map of beat_id -> beat_name from all retailers (real names only)
    const beatMap = new Map<string, string>();
    retailers.forEach(r => {
      if (!r.beat_id) return;
      const newName = r.beat_name && !isBeatSlug(r.beat_name) ? r.beat_name : null;
      if (!newName) return;
      const currentName = beatMap.get(r.beat_id);
      if (!currentName || isBeatSlug(currentName)) {
        beatMap.set(r.beat_id, newName);
      }
    });

    // Convert to array of objects sorted by display name
    return Array.from(beatMap.entries())
      .map(([beat_id, beat_name]) => ({ beat_id, beat_name }))
      .sort((a, b) => a.beat_name.localeCompare(b.beat_name));
  }, [retailers]);

  // Retailer stats — Total includes retailers not yet assigned to a beat
  const retailerStats = useMemo(() => {
    const isUnassigned = (b?: string | null) => !b || b === 'unassigned' || b.trim() === '';
    let active = 0, inactive = 0, unassigned = 0, assigned = 0, sharedWithMe = 0, myOwned = 0, duplicates = 0;
    for (const r of retailers) {
      const status = (r.status || '').toLowerCase();
      if (status === 'inactive') inactive++; else active++;
      if (isUnassigned(r.beat_id)) unassigned++; else assigned++;
      if (user && r.user_id && r.user_id !== user.id) sharedWithMe++;
      else myOwned++;
      if ((r.duplicate_risk_score ?? 0) >= 70) duplicates++;
    }
    return { total: retailers.length, active, inactive, unassigned, assigned, sharedWithMe, myOwned, duplicates };
  }, [retailers, user]);




  const openEdit = (retailer: Retailer) => {
    setSelectedRetailer(retailer);
    setEditForm({
      id: retailer.id,
      name: retailer.name,
      phone: retailer.phone || '',
      address: retailer.address,
      category: retailer.category,
      priority: retailer.priority,
      status: retailer.status,
      notes: retailer.notes,
      parent_type: retailer.parent_type,
      parent_name: retailer.parent_name,
      location_tag: retailer.location_tag,
      retail_type: retailer.retail_type,
      potential: retailer.potential,
      competitorsString: retailer.competitors ? retailer.competitors.join(', ') : ''
    });
    setEditDialogOpen(true);
  };

  const openRetailerDetail = (retailer: Retailer) => {
    setSelectedRetailerForDetail(retailer);
    setDetailModalOpen(true);
  };

  const openRetailerAnalytics = (retailer: Retailer) => {
    setSelectedRetailerForAnalytics(retailer);
    setAnalyticsModalOpen(true);
  };

  const openAddToVisit = (retailer: Retailer) => {
    setSelectedRetailerForVisit(retailer);
    setAddToVisitModalOpen(true);
  };

  const openMassEdit = () => {
    setMassEditModalOpen(true);
  };

  const confirmAssignBeat = async () => {
    if (!selectedRetailer) return;
    const chosenBeat = (existingBeat && existingBeat !== "__new__") ? existingBeat : newBeat.trim();
    if (!chosenBeat) {
      toast({ title: "Choose a beat", description: "Pick an existing beat or enter a new name." });
      return;
    }
    const { error } = await supabase
      .from("retailers")
      .update({ beat_id: chosenBeat })
      .eq("id", selectedRetailer.id)
      .eq("user_id", user?.id);
    if (error) {
      toast({ title: "Failed to assign beat", description: error.message, variant: "destructive" });
    } else {
      toast({ title: "Assigned", description: `${selectedRetailer.name} → ${chosenBeat}` });
      setBeatDialogOpen(false);
      setSelectedRetailer(null);
      refreshRetailers();
    }
  }; 

  const updateRetailer = async () => {
    if (!editForm) return;
    const { error } = await supabase
      .from("retailers")
      .update({
        name: editForm.name,
        phone: editForm.phone || null,
        address: editForm.address,
        category: editForm.category,
        priority: editForm.priority,
        status: editForm.status,
        notes: editForm.notes || null,
        parent_type: editForm.parent_type || null,
        parent_name: editForm.parent_name || null,
        location_tag: editForm.location_tag || null,
        retail_type: editForm.retail_type || null,
        potential: editForm.potential || null,
        competitors: editForm.competitorsString
          ? editForm.competitorsString.split(',').map(s => s.trim()).filter(Boolean)
          : null,
      })
      .eq("id", editForm.id)
      .eq("user_id", user?.id);
    if (error) {
      toast({ title: "Failed to update", description: error.message, variant: "destructive" });
    } else {
      toast({ title: "Updated", description: "Retailer updated successfully." });
      setEditDialogOpen(false);
      setEditForm(null);
      refreshRetailers();
    }
  };

  const handleDeleteClick = (retailer: Retailer) => {
    setIsBulkDelete(false);
    openDeleteDialog(retailer.id, retailer.name);
  };

  const handleBulkDeleteClick = () => {
    if (selectedRetailerIds.length === 0) return;
    setIsBulkDelete(true);
    openDeleteDialog('bulk', `${selectedRetailerIds.length} retailer${selectedRetailerIds.length > 1 ? 's' : ''}`);
  };

  const handleConfirmDelete = async () => {
    if (isBulkDelete) {
      await performBulkDelete();
    } else if (deleteItemId) {
      const retailer = retailers.find(r => r.id === deleteItemId);
      if (retailer) {
        await performSingleDelete(retailer);
      }
    }
    closeDeleteDialog();
  };

  const performSingleDelete = async (retailer: Retailer) => {
    // Move to recycle bin first
    const movedToRecycleBin = await moveToRecycleBin({
      tableName: 'retailers',
      recordId: retailer.id,
      recordData: retailer,
      moduleName: 'Retailers',
      recordName: retailer.name
    });

    if (!movedToRecycleBin) {
      toast({ title: "Failed to delete", description: "Could not move to recycle bin", variant: "destructive" });
      return;
    }

    // Now delete from retailers table
    const { error } = await supabase
      .from("retailers")
      .delete()
      .eq("id", retailer.id)
      .eq("user_id", user?.id);
    
    if (error) {
      toast({ title: "Failed to delete", description: error.message, variant: "destructive" });
    } else {
      toast({ title: "Moved to Recycle Bin", description: `${retailer.name} can be restored from Recycle Bin.` });
      refreshRetailers();
    }
  };

  const performBulkDelete = async () => {
    const count = selectedRetailerIds.length;
    setLoading(true);
    
    // Get retailer data for recycle bin
    const retailersToDelete = retailers.filter(r => selectedRetailerIds.includes(r.id));
    
    // Move each to recycle bin
    for (const retailer of retailersToDelete) {
      await moveToRecycleBin({
        tableName: 'retailers',
        recordId: retailer.id,
        recordData: retailer,
        moduleName: 'Retailers',
        recordName: retailer.name
      });
    }

    // Now delete from retailers table
    const { error } = await supabase
      .from("retailers")
      .delete()
      .in("id", selectedRetailerIds)
      .eq("user_id", user?.id);
    
    if (error) {
      toast({ title: "Failed to delete", description: error.message, variant: "destructive" });
    } else {
      toast({ title: "Moved to Recycle Bin", description: `${count} retailer${count > 1 ? 's' : ''} can be restored from Recycle Bin.` });
      setSelectedRetailerIds([]);
      refreshRetailers();
    }
    setLoading(false);
  };


  const toggleSelectAll = () => {
    if (selectedRetailerIds.length === filtered.length) {
      setSelectedRetailerIds([]);
    } else {
      setSelectedRetailerIds(filtered.map(r => r.id));
    }
  };

  const toggleSelectRetailer = (retailerId: string) => {
    setSelectedRetailerIds(prev => 
      prev.includes(retailerId) 
        ? prev.filter(id => id !== retailerId)
        : [...prev, retailerId]
    );
  };

  const saveNewEntity = async () => {
    if (!user) return;
    if (!newForm.name || !newForm.phone || !newForm.address) {
      toast({ title: "Missing Information", description: "Please fill in name, phone and address", variant: "destructive" });
      return;
    }
    const payload: any = {
      user_id: user.id,
      name: newForm.name,
      phone: newForm.phone,
      address: newForm.address,
      entity_type: newForm.entity_type,
      beat_id: newForm.beat_id || 'unassigned',
      status: 'active'
    };
    const { data, error } = await supabase.from('retailers').insert(payload).select('*').maybeSingle();
    if (error) {
      toast({ title: 'Failed to save', description: error.message, variant: 'destructive' });
      return;
    }
    if (data?.id) {
      const { maybeTriggerWhatsAppVerification } = await import('@/utils/retailerVerificationTrigger');
      maybeTriggerWhatsAppVerification(data.id, payload.phone);
      const { sendRetailerWelcomeWhatsApp } = await import('@/utils/retailerWelcomeWhatsAppTrigger');
      sendRetailerWelcomeWhatsApp(data.id, payload.phone);
      const { awardRetailerCreated } = await import('@/utils/gamificationEventDispatcher');
      awardRetailerCreated({ id: data.id, latitude: (data as any).latitude, longitude: (data as any).longitude, source: 'my_retailers' });
    }

    toast({ title: 'Added', description: `${newForm.name} saved successfully. Fill in additional details now.` });
    setAddOpen(false);
    setNewForm({ name: '', phone: '', address: '', entity_type: 'retailer', beat_id: '' });
    
    // Open detail modal immediately with the newly created retailer data
    if (data) {
      setSelectedRetailerForDetail(data as Retailer);
      setDetailModalOpen(true);
    }
    
    // Refresh the list
    await refreshRetailers();
  };

  useEffect(() => {
    const state = location.state as any;
    if (state?.openRetailerId && retailers.length) {
      const found = retailers.find((x) => x.id === state.openRetailerId);
      if (found) openEdit(found);
    }
  }, [location.state, retailers]);

  // Navigate to Order Entry — either directly (in-beat) or via OOB confirm dialog
  const handlePlaceOrder = useCallback((r: Retailer) => {
    const inBeat = isInTodaysBeat(r.beat_id);
    if (inBeat || !oobEnabled) {
      clearOutOfBeatContext();
      navigate(`/order-entry?phoneOrder=true&retailerId=${r.id}&retailer=${encodeURIComponent(r.name)}`);
      return;
    }
    // Out-of-beat: open confirm dialog to capture reason + GPS as configured
    setOobDialogRetailer(r);
    setOobReason('');
    setOobGps(null);
    setOobDialogOpen(true);
  }, [isInTodaysBeat, oobEnabled, navigate]);

  const captureOobGps = useCallback(() => {
    if (!('geolocation' in navigator)) {
      toast({ title: 'GPS unavailable', description: 'This device does not support location.', variant: 'destructive' });
      return;
    }
    setOobGpsCapturing(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setOobGps({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setOobGpsCapturing(false);
      },
      (err) => {
        setOobGpsCapturing(false);
        toast({ title: 'Location failed', description: err.message || 'Could not capture GPS.', variant: 'destructive' });
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }, []);

  const confirmOobAndPlace = useCallback(() => {
    if (!oobDialogRetailer) return;
    if (oobCfg?.oob_require_reason && !oobReason.trim()) {
      toast({ title: 'Reason required', description: 'Please enter a reason for the out-of-beat visit.', variant: 'destructive' });
      return;
    }
    if (oobCfg?.oob_require_gps && !oobGps) {
      toast({ title: 'GPS required', description: 'Please capture your location.', variant: 'destructive' });
      return;
    }
    setOutOfBeatContext({
      retailerId: oobDialogRetailer.id,
      reason: oobReason.trim(),
      gpsLat: oobGps?.lat,
      gpsLng: oobGps?.lng,
    });
    const r = oobDialogRetailer;
    setOobDialogOpen(false);
    setOobDialogRetailer(null);
    navigate(`/order-entry?phoneOrder=true&retailerId=${r.id}&retailer=${encodeURIComponent(r.name)}`);
  }, [oobDialogRetailer, oobCfg, oobReason, oobGps, navigate]);


  // Show skeleton during initial load for smooth UX - no flicker
  if (!initialLoadComplete && loading) {
    return (
      <Layout>
        <RetailersSkeleton />
      </Layout>
    );
  }

  return (
    <Layout>
      <section className="container mx-auto p-4 space-y-4 animate-fade-in">
        <Card className="bg-gradient-primary text-primary-foreground">
          <CardHeader className="pb-3 px-4 sm:px-6 pt-4 sm:pt-6">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 flex-wrap">
                <CardTitle className="text-lg sm:text-xl font-bold whitespace-nowrap">My Retailers</CardTitle>
              </div>
              <CompactMultiUserSelector
                selectedUserIds={selectedUserIds}
                onSelectionChange={setSelectedUserIds}
                enableOnBehalf
                className="bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20 flex-shrink-0"
              />
            </div>
          </CardHeader>
        </Card>

        {/* Stats Dashboard — includes retailers without a beat */}
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-3">
          <Card
            className={`text-center cursor-pointer hover:shadow-md transition-all ${statusFilter === 'all' ? 'ring-2 ring-primary' : ''}`}
            onClick={() => setStatusFilter('all')}
          >
            <CardContent className="p-4">
              <div className="text-2xl font-bold text-primary">{retailerStats.total.toLocaleString()}</div>
              <div className="text-sm text-muted-foreground">Total Retailers</div>
            </CardContent>
          </Card>
          <Card
            className={`text-center cursor-pointer hover:shadow-md transition-all ${statusFilter === 'active' ? 'ring-2 ring-emerald-500' : ''}`}
            onClick={() => setStatusFilter('active')}
          >
            <CardContent className="p-4">
              <div className="text-2xl font-bold text-emerald-600">{retailerStats.active.toLocaleString()}</div>
              <div className="text-sm text-muted-foreground">Active</div>
            </CardContent>
          </Card>
          <Card
            className={`text-center cursor-pointer hover:shadow-md transition-all ${statusFilter === 'inactive' ? 'ring-2 ring-slate-500' : ''}`}
            onClick={() => setStatusFilter('inactive')}
          >
            <CardContent className="p-4">
              <div className="text-2xl font-bold text-slate-600">{retailerStats.inactive.toLocaleString()}</div>
              <div className="text-sm text-muted-foreground">Inactive</div>
            </CardContent>
          </Card>
          <Card
            className={`text-center cursor-pointer hover:shadow-md transition-all ${statusFilter === 'assigned' ? 'ring-2 ring-blue-500' : ''}`}
            onClick={() => setStatusFilter('assigned')}
          >
            <CardContent className="p-4">
              <div className="text-2xl font-bold text-blue-600">{retailerStats.assigned.toLocaleString()}</div>
              <div className="text-sm text-muted-foreground">With Beat</div>
            </CardContent>
          </Card>
          <Card
            className={`text-center cursor-pointer hover:shadow-md transition-all ${statusFilter === 'unassigned' ? 'ring-2 ring-amber-500' : ''}`}
            onClick={() => setStatusFilter('unassigned')}
          >
            <CardContent className="p-4">
              <div className="text-2xl font-bold text-amber-600">{retailerStats.unassigned.toLocaleString()}</div>
              <div className="text-sm text-muted-foreground">Unassigned</div>
            </CardContent>
          </Card>
          <Card
            className={`text-center cursor-pointer hover:shadow-md transition-all ${statusFilter === 'shared' ? 'ring-2 ring-purple-500' : ''}`}
            onClick={() => setStatusFilter('shared')}
          >
            <CardContent className="p-4">
              <div className="text-2xl font-bold text-purple-600">{retailerStats.sharedWithMe.toLocaleString()}</div>
              <div className="text-sm text-muted-foreground">Shared With Me</div>
            </CardContent>
          </Card>
          <Card className="text-center">
            <CardContent className="p-4">
              <div className="text-2xl font-bold text-indigo-600">{retailerStats.myOwned.toLocaleString()}</div>
              <div className="text-sm text-muted-foreground">My Owned</div>
            </CardContent>
          </Card>
          <Card
            className={canSeeDuplicates ? "cursor-pointer text-center transition-shadow hover:shadow-md" : "text-center"}
            onClick={canSeeDuplicates ? () => setShowDuplicates(v => !v) : undefined}
            role={canSeeDuplicates ? "button" : undefined}
            aria-expanded={canSeeDuplicates ? showDuplicates : undefined}
          >
            <CardContent className="p-4">
              <div className="text-2xl font-bold text-rose-600">
                {(dupGroupCount ?? retailerStats.duplicates).toLocaleString()}
              </div>
              <div className="text-sm text-muted-foreground">Duplicate Suspects</div>
              <div className="text-xs text-muted-foreground mt-1">
                {!canSeeDuplicates
                  ? "Risk \u226570"
                  : showDuplicates ? "Hide the list" : "Tap to review and merge"}
              </div>
            </CardContent>
          </Card>
        </div>

        {showDuplicates && canSeeDuplicates && (
          <RetailerDuplicatesPanel
            canMerge={canMergeRetailers}
            onCounts={c => setDupGroupCount(c.groups)}
          />
        )}

        {statusFilter !== 'all' && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <span>Filtered by: <strong className="text-foreground capitalize">{statusFilter}</strong></span>
            <Button variant="ghost" size="sm" onClick={() => setStatusFilter('all')}>
              Clear filter ×
            </Button>
          </div>
        )}





        <Card>
          <CardContent className="pt-6 space-y-3">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" size={16} />
                <Input placeholder="Search by name, phone, address, category, beat" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9 pr-10" />
              </div>
              <VoiceSearchButton onSearchResult={(text) => setSearch(text)} />
              <Button 
                variant="secondary" 
                data-testid="add-retailer-button"
                onClick={() => {
                  const originalReturnTo = location.state?.returnTo || '/my-retailers';
                  navigate('/add-retailer', { state: { returnTo: originalReturnTo } });
                }}
              >
                <Plus className="mr-2 h-4 w-4" /> Add
              </Button>
            </div>
            
            <div className="flex flex-wrap gap-3 mb-4">
              <Button onClick={openMassEdit} variant="outline" size="sm" className="flex items-center gap-1">
                <Users size={16} />
                Mass Edit Retailers
              </Button>
              <Button onClick={() => setBulkImportModalOpen(true)} variant="outline" size="sm" className="flex items-center gap-1">
                <Plus size={16} />
                Bulk Import
              </Button>
              <Button onClick={() => setExportOpen(true)} variant="outline" size="sm" className="flex items-center gap-1">
                <Download size={16} />
                Export Retailers
              </Button>
              {selectedRetailerIds.length > 0 && (
                <Button onClick={handleBulkDeleteClick} variant="destructive" size="sm" className="flex items-center gap-1">
                  <Trash2 size={16} />
                  Delete Selected ({selectedRetailerIds.length})
                </Button>
              )}

            </div>
            
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <label className="text-xs text-muted-foreground">Potential</label>
                <Select value={potentialFilter} onValueChange={(v) => setPotentialFilter(v === "all" ? undefined : v)}>
                  <SelectTrigger>
                    <SelectValue placeholder="All" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="low">Low</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Category</label>
                <Select value={categoryFilter} onValueChange={(v) => setCategoryFilter(v === "all" ? undefined : v)}>
                  <SelectTrigger>
                    <SelectValue placeholder="All" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    {categories.map(c => (
                      <SelectItem key={c} value={c}>{c}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Retailer Type</label>
                <Select value={retailTypeFilter} onValueChange={(v) => setRetailTypeFilter(v === "all" ? undefined : v)}>
                  <SelectTrigger>
                    <SelectValue placeholder="All" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    {retailTypes.map(rt => (
                      <SelectItem key={rt} value={rt}>{rt}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Beat</label>
                <Select value={beatFilter} onValueChange={(v) => setBeatFilter(v === "all" ? undefined : v)}>
                  <SelectTrigger>
                    <SelectValue placeholder="All" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    {beats.map(b => (
                      <SelectItem key={b.beat_id} value={b.beat_id}>{b.beat_name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            {/* Mobile Card View */}
            <div className="md:hidden space-y-3">
              {paginatedRetailers.map(r => (
                <Card key={r.id} className="p-4">
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Checkbox
                            checked={selectedRetailerIds.includes(r.id)}
                            onCheckedChange={() => toggleSelectRetailer(r.id)}
                          />
                          <h3 
                            className="font-semibold cursor-pointer hover:text-primary flex items-center gap-2"
                            onClick={() => openRetailerDetail(r)}
                          >
                            {r.name}
                            {r.verified && (
                              <CheckCircle2 className="h-4 w-4 text-blue-600" />
                            )}
                            {r.user_id !== user?.id && (
                              <span className="ml-1 text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full">
                                Shared
                              </span>
                            )}
                            {oobEnabled && !isInTodaysBeat(r.beat_id) && (
                              <span className="ml-1 text-xs bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                                <AlertTriangle className="h-3 w-3" /> Out of beat
                              </span>
                            )}
                          </h3>
                        </div>
                      <div className="flex items-center gap-1">
                        {canPlaceOrderForRow(r) && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => handlePlaceOrder(r)}
                            className="h-8 w-8 p-0"
                            title={isViewingOther ? `Place order on behalf of ${r.owner_name || 'user'}` : (oobEnabled && !isInTodaysBeat(r.beat_id) ? 'Out-of-beat order' : 'Phone Order')}
                          >
                            <ShoppingCart className="h-4 w-4" />
                          </Button>
                        )}
                        <Button 
                          size="sm" 
                          variant="ghost" 
                          onClick={() => openAddToVisit(r)} 
                          className="h-8 w-8 p-0"
                          title="Add to visit"
                        >
                          <Calendar className="h-4 w-4" />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => navigate('/add-retailer', { state: { retailer: r, returnTo: '/my-retailers' } })} className="h-8 w-8 p-0">
                          <Pencil className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                    
                    <RetailerInsightLine line={retailerInsights.get(r.id)} />
                    <div className="space-y-2 text-sm">
                      {r.phone && (
                        <a 
                          href={`tel:${r.phone.replace(/\s+/g, '')}`}
                          className="flex items-center gap-2 text-primary hover:underline cursor-pointer"
                          onClick={(e) => {
                            e.stopPropagation();
                            window.location.href = `tel:${r.phone.replace(/\s+/g, '')}`;
                          }}
                        >
                          <Phone size={14} />
                          <span className="text-muted-foreground">Phone:</span>
                          <span>{r.phone}</span>
                        </a>
                      )}
                      <div className="flex items-start gap-2">
                        <span className="text-muted-foreground">Address:</span>
                        <span className="flex-1">{r.address}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-muted-foreground">Beat:</span>
                        <span>{formatBeatName(r)}</span>
                      </div>
                      {selectedUserIds.length > 1 && r.owner_name && (
                        <div className="flex items-center gap-2">
                          <span className="text-muted-foreground">Owner:</span>
                          <span className="font-medium">{r.owner_name}</span>
                        </div>
                      )}
                      {r.category && (
                        <div className="flex items-center gap-2">
                          <span className="text-muted-foreground">Category:</span>
                          <span>{r.category}</span>
                        </div>
                      )}
                      {/* Credit Score Display */}
                      <div className="pt-2 border-t">
                        <CreditScoreDisplay retailerId={r.id} variant="compact" showCreditLimit />
                      </div>
                    </div>
                  </div>
                </Card>
              ))}
              {paginatedRetailers.length === 0 && (
                <div className="text-center py-12">
                  {loading || isUserChanging ? (
                    <div className="space-y-2">
                      <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full mx-auto"></div>
                      <p className="text-muted-foreground">{loadingProgress || 'Loading...'}</p>
                    </div>
                  ) : loadFailed && retailers.length === 0 ? (
                    <div className="space-y-3" data-testid="retailers-load-failed">
                      <AlertTriangle className="h-12 w-12 text-muted-foreground mx-auto opacity-50" />
                      <p className="text-muted-foreground font-medium">Could not load your retailers</p>
                      <p className="text-sm text-muted-foreground">The connection is too slow or not available, and nothing is stored on this device yet.</p>
                      <Button variant="outline" onClick={refreshRetailers} className="mt-2">Try again</Button>
                    </div>
                  ) : retailers.length === 0 ? (
                    <div className="space-y-3">
                      <Users className="h-12 w-12 text-muted-foreground mx-auto opacity-50" />
                      <p className="text-muted-foreground font-medium">No data available for this user</p>
                      <p className="text-sm text-muted-foreground">This user has no retailers assigned yet.</p>
                      <Button 
                        variant="outline" 
                        onClick={() => navigate('/add-retailer', { state: { returnTo: '/my-retailers' } })}
                        className="mt-2"
                      >
                        <Plus className="mr-2 h-4 w-4" /> Add Retailer
                      </Button>
                    </div>
                  ) : (
                    <p className="text-muted-foreground">No retailers match your filters</p>
                  )}
                </div>
              )}
              
              {/* Mobile Pagination */}
              <PaginationControls
                currentPage={currentPage}
                totalPages={totalPages}
                startIndex={startIndex}
                endIndex={endIndex}
                totalItems={totalItems}
                hasNextPage={hasNextPage}
                hasPrevPage={hasPrevPage}
                onNextPage={nextPage}
                onPrevPage={prevPage}
                onGoToPage={goToPage}
              />
            </div>

            {/* Desktop Table View */}
            <div className="hidden md:block overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[50px]">
                      <Checkbox
                        checked={filtered.length > 0 && selectedRetailerIds.length === filtered.length}
                        onCheckedChange={toggleSelectAll}
                      />
                    </TableHead>
                    <TableHead>Name</TableHead>
                    {selectedUserIds.length > 1 && <TableHead>Owner</TableHead>}
                    <TableHead>Phone Number</TableHead>
                    <TableHead>Address</TableHead>
                    <TableHead>Beat</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedRetailers.map(r => {
                    const shortAddress = r.address.length > 30 ? r.address.substring(0, 30) + '...' : r.address;
                    const isAddressExpanded = expandedAddress === r.id;
                    
                    const beatDisplay = formatBeatName(r);
                    const shortBeat = beatDisplay && beatDisplay.length > 15 ? beatDisplay.substring(0, 15) + '...' : beatDisplay;
                    const isBeatExpanded = expandedBeat === r.id;
                    
                    return (
                      <TableRow key={r.id}>
                        <TableCell>
                          <Checkbox
                            checked={selectedRetailerIds.includes(r.id)}
                            onCheckedChange={() => toggleSelectRetailer(r.id)}
                          />
                        </TableCell>
                         <TableCell 
                          className="font-medium cursor-pointer hover:text-primary"
                          onClick={() => openRetailerDetail(r)}
                          title="Click to view retailer details"
                        >
                          <div className="flex items-center gap-2">
                            {r.name}
                            {r.verified && (
                              <CheckCircle2 className="h-4 w-4 text-blue-600" />
                            )}
                            {r.user_id !== user?.id && (
                              <span className="ml-1 text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full">
                                Shared
                              </span>
                            )}
                          </div>
                          <RetailerInsightLine line={retailerInsights.get(r.id)} className="mt-2 max-w-sm" />
                        </TableCell>
                        {selectedUserIds.length > 1 && (
                          <TableCell className="text-sm text-muted-foreground">
                            {r.owner_name || '-'}
                          </TableCell>
                        )}
                        <TableCell>
                          {r.phone ? (
                            <a 
                              href={`tel:${r.phone.replace(/\s+/g, '')}`}
                              className="flex items-center gap-1 text-primary hover:underline cursor-pointer"
                              onClick={(e) => {
                                e.stopPropagation();
                                window.location.href = `tel:${r.phone.replace(/\s+/g, '')}`;
                              }}
                            >
                              <Phone size={14} />
                              {r.phone}
                            </a>
                          ) : '-'}
                        </TableCell>
                        <TableCell 
                          className="max-w-[200px] cursor-pointer hover:text-primary"
                          onClick={() => setExpandedAddress(isAddressExpanded ? null : r.id)}
                          title="Click to expand/collapse address"
                        >
                          {isAddressExpanded ? r.address : shortAddress}
                        </TableCell>
                        <TableCell 
                          className="max-w-[150px] cursor-pointer hover:text-primary"
                          onClick={() => setExpandedBeat(isBeatExpanded ? null : r.id)}
                          title="Click to expand/collapse beat"
                        >
                          {isBeatExpanded ? beatDisplay : shortBeat}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            {canPlaceOrderForRow(r) && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => handlePlaceOrder(r)}
                                className="h-8 w-8 p-0"
                                title={isViewingOther ? `Place order on behalf of ${r.owner_name || 'user'}` : (oobEnabled && !isInTodaysBeat(r.beat_id) ? 'Out-of-beat order' : 'Phone Order')}
                              >
                                <ShoppingCart className="h-4 w-4" />
                              </Button>
                            )}
                            <Button 
                              size="sm" 
                              variant="ghost" 
                              onClick={() => openAddToVisit(r)} 
                              className="h-8 w-8 p-0"
                              title="Add to visit"
                            >
                              <Calendar className="h-4 w-4" />
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => navigate('/add-retailer', { state: { retailer: r, returnTo: '/my-retailers' } })} className="h-8 w-8 p-0">
                              <Pencil className="h-4 w-4" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {paginatedRetailers.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={selectedUserIds.length > 1 ? 7 : 6} className="text-center py-12">
                        {loading || isUserChanging ? (
                          <div className="space-y-2">
                            <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full mx-auto"></div>
                            <p className="text-muted-foreground">{loadingProgress || 'Loading...'}</p>
                          </div>
                        ) : loadFailed && retailers.length === 0 ? (
                          <div className="space-y-3" data-testid="retailers-load-failed">
                            <AlertTriangle className="h-12 w-12 text-muted-foreground mx-auto opacity-50" />
                            <p className="text-muted-foreground font-medium">Could not load your retailers</p>
                            <p className="text-sm text-muted-foreground">The connection is too slow or not available, and nothing is stored on this device yet.</p>
                            <Button variant="outline" onClick={refreshRetailers} className="mt-2">Try again</Button>
                          </div>
                        ) : retailers.length === 0 ? (
                          <div className="space-y-3">
                            <Users className="h-12 w-12 text-muted-foreground mx-auto opacity-50" />
                            <p className="text-muted-foreground font-medium">No data available for this user</p>
                            <p className="text-sm text-muted-foreground">This user has no retailers assigned yet.</p>
                            <Button 
                              variant="outline" 
                              onClick={() => navigate('/add-retailer', { state: { returnTo: '/my-retailers' } })}
                              className="mt-2"
                            >
                              <Plus className="mr-2 h-4 w-4" /> Add Retailer
                            </Button>
                          </div>
                        ) : (
                          <p className="text-muted-foreground">No retailers match your filters</p>
                        )}
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
              
              {/* Desktop Pagination */}
              <PaginationControls
                currentPage={currentPage}
                totalPages={totalPages}
                startIndex={startIndex}
                endIndex={endIndex}
                totalItems={totalItems}
                hasNextPage={hasNextPage}
                hasPrevPage={hasPrevPage}
                onNextPage={nextPage}
                onPrevPage={prevPage}
                onGoToPage={goToPage}
              />
            </div>
          </CardContent>
        </Card>

        {/* Add Retailer to Visit Modal */}
        <AddRetailerToVisitModal
          isOpen={addToVisitModalOpen}
          onClose={() => setAddToVisitModalOpen(false)}
          retailer={selectedRetailerForVisit}
          onVisitCreated={() => {
            setAddToVisitModalOpen(false);
            setSelectedRetailerForVisit(null);
          }}
        />

        {/* Mass Retailer Edit (field picker + A/B exchange) */}
        <MassRetailerEditModal
          open={massEditModalOpen}
          onOpenChange={setMassEditModalOpen}
          onSuccess={() => {
            refreshRetailers();
            setMassEditModalOpen(false);
          }}
        />

        {/* Retailer Detail Modal */}
        <RetailerDetailModal
          isOpen={detailModalOpen}
          onClose={() => setDetailModalOpen(false)}
          retailer={selectedRetailerForDetail}
          onSuccess={() => {
            refreshRetailers();
            setDetailModalOpen(false);
            setSelectedRetailerForDetail(null);
          }}
        />

        {/* Bulk Import Modal */}
        <BulkImportRetailersModal
          open={bulkImportModalOpen}
          onOpenChange={setBulkImportModalOpen}
          onSuccess={refreshRetailers}
        />

        {/* Retailer Analytics Modal */}
        {selectedRetailerForAnalytics && (
          <RetailerAnalytics
            isOpen={analyticsModalOpen}
            retailer={{
              id: selectedRetailerForAnalytics.id,
              name: selectedRetailerForAnalytics.name,
              type: selectedRetailerForAnalytics.entity_type || 'retailer',
              phone: selectedRetailerForAnalytics.phone || '',
              address: selectedRetailerForAnalytics.address,
              lastVisitDate: selectedRetailerForAnalytics.last_visit_date || undefined,
              isSelected: false,
              priority: selectedRetailerForAnalytics.priority as "high" | "medium" | "low" | undefined,
              metrics: {
                avgOrders3Months: selectedRetailerForAnalytics.order_value || 0,
                avgOrderPerVisit: selectedRetailerForAnalytics.order_value || 0,
                visitsIn3Months: 0
              }
            }}
            onClose={() => {
              setAnalyticsModalOpen(false);
              setSelectedRetailerForAnalytics(null);
            }}
          />
        )}

        {/* Delete Confirmation Dialog */}
        <DeleteConfirmDialog
          open={isDeleteOpen}
          onOpenChange={setDeleteOpen}
          onConfirm={handleConfirmDelete}
          title={isBulkDelete ? "Delete Selected Retailers" : "Delete Retailer"}
          description={isBulkDelete 
            ? `Are you sure you want to delete ${deleteItemName}? They will be moved to the recycle bin and can be restored later.`
            : `Are you sure you want to delete "${deleteItemName}"? It will be moved to the recycle bin and can be restored later.`
          }
        />

        <RetailerExportDialog
          open={exportOpen}
          onOpenChange={setExportOpen}
          retailers={filtered as any}
          filteredCount={filtered.length}
        />

        {/* Out-of-beat confirm dialog */}
        <Dialog open={oobDialogOpen} onOpenChange={(v) => { if (!v) { setOobDialogOpen(false); setOobDialogRetailer(null); } }}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-amber-700">
                <AlertTriangle className="h-5 w-5" />
                Out-of-beat order
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-3 text-sm">
              <div className="rounded-md border border-amber-300 bg-amber-50 text-amber-900 px-3 py-2">
                This retailer is outside today's planned beat.
                {oobDialogRetailer && (
                  <div className="mt-1 font-medium">{oobDialogRetailer.name}</div>
                )}
              </div>

              {oobCfg?.oob_require_reason && (
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">
                    Reason <span className="text-destructive">*</span>
                  </label>
                  <Textarea
                    value={oobReason}
                    onChange={(e) => setOobReason(e.target.value)}
                    placeholder="Why are you visiting this retailer today?"
                    rows={3}
                    maxLength={300}
                  />
                </div>
              )}

              {oobCfg?.oob_require_gps && (
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">
                    Location <span className="text-destructive">*</span>
                  </label>
                  {oobGps ? (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <MapPin className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Captured: {oobGps.lat.toFixed(5)}, {oobGps.lng.toFixed(5)}</span>
                      <Button size="sm" variant="ghost" onClick={captureOobGps} disabled={oobGpsCapturing}>Refresh</Button>
                    </div>
                  ) : (
                    <Button size="sm" variant="outline" onClick={captureOobGps} disabled={oobGpsCapturing}>
                      <MapPin className="h-4 w-4 mr-1" />
                      {oobGpsCapturing ? 'Capturing…' : 'Capture GPS'}
                    </Button>
                  )}
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => { setOobDialogOpen(false); setOobDialogRetailer(null); }}>Cancel</Button>
              <Button onClick={confirmOobAndPlace}>Continue to order</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </section>
    </Layout>
  );
};

export default MyRetailers;

