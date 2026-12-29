import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useCurrency } from "@/contexts/CurrencyContext";
import { Calendar as CalendarIcon, FileText, Plus, TrendingUp, Route, CheckCircle, CalendarDays, MapPin, Users, Clock, Truck, ArrowUpDown, RefreshCw, Download, Sparkles, Loader2, BarChart3 } from "lucide-react";
import { ModuleHelpButton } from "@/components/help/ModuleHelpButton";

import { CompactMultiUserSelector } from "@/components/CompactMultiUserSelector";
import { PointsDetailsModal } from "@/components/PointsDetailsModal";
import { CollectTodayDrawer } from "@/components/CollectTodayDrawer";
import { format, startOfWeek, addDays, isSameDay, startOfMonth, endOfMonth, addWeeks, subWeeks, differenceInDays } from "date-fns";
import { SearchInput } from "@/components/SearchInput";
import { VoiceSearchButton } from "@/components/VoiceSearchButton";
import { VisitCard } from "@/components/VisitCard";
import { DistributorVisitsTable } from "@/components/distributor/DistributorVisitsTable";
import { VirtualizedVisitList } from "@/components/VirtualizedVisitList";
import { CreateNewVisitModal } from "@/components/CreateNewVisitModal";
import { VisitFilters, FilterOptions } from "@/components/VisitFilters";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Calendar } from "@/components/ui/calendar";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Layout } from "@/components/Layout";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { cn } from "@/lib/utils";
import { TimelineView } from "@/components/TimelineView";
import { toast } from "sonner";
import { useRecommendations } from "@/hooks/useRecommendations";

import { VanStockManagement } from "@/components/VanStockManagement";
import { useLocationFeature } from "@/hooks/useLocationFeature";
import { offlineStorage, STORES } from "@/lib/offlineStorage";
import { shouldSuppressError } from "@/utils/offlineErrorHandler";
import { useVisitsDataOptimized } from "@/hooks/useVisitsDataOptimized";
import { schedulePrefetch } from "@/utils/backgroundProductPrefetch";
import { Preferences } from "@capacitor/preferences";
import { useConnectivity } from "@/hooks/useConnectivity";
import { useProfilePermissions } from "@/hooks/useProfilePermissions";
import { usePermissions } from "@/hooks/usePermissions";
import { useAdminAccess } from "@/hooks/useAdminAccess";
import { getLocalTodayDate, toLocalISODate } from "@/utils/dateUtils";
import { SyncDataModal } from "@/components/SyncDataModal";
import { InsightsPanel } from "@/components/visits/InsightsPanel";
import { CarryForwardBanner } from "@/components/visits/CarryForwardBanner";
import { MissedBeatsSection } from "@/components/visits/MissedBeatsSection";
import { StartBeatButton } from "@/components/StartBeatButton";
import { AddActivityModal } from "@/components/AddActivityModal";

import { ActivityEventsTable } from "@/components/ActivityEventsTable";

import { ActivityVisitDetail } from "@/components/ActivityVisitDetail";
import { useActivityVisits } from "@/hooks/useActivityVisits";
import { useRetailerInsights } from "@/hooks/useRetailerInsights";
import { useVisitOptimizerInsights, type RouteStop } from "@/hooks/useVisitOptimizerInsights";
import { useSalesCoachInsights, type CoachRow } from "@/hooks/useSalesCoachInsights";
import { prefetchPitchSuggestions } from "@/utils/pitchSuggestionsCache";
import { VisitOptimizerRouteCard } from "@/components/VisitOptimizerRouteCard";
import type { VisitAiInsight } from "@/components/VisitCard";

const inrCompact = (n: number) =>
  `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

/** Display-only sentences built from the stored agent numbers (same pattern
 * as the beat-card nudge) — the agents computed the figures, we narrate.
 * Wording is drawn from small variant pools keyed by retailer id so cards
 * read personally written rather than uniform; the figures never change. */
const wordingIndex = (key: string, variants: number) => {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % variants;
};

function routeInsightLine(s: RouteStop): string {
  // Prefer the AI-written line stored on the stop by the Visit Optimiser run.
  if (s.insightLine) return s.insightLine;
  const parts: string[] = [];
  parts.push(
    s.daysSinceLastVisit == null
      ? "no visit done here yet"
      : s.daysSinceLastVisit === 0
        ? "you came here earlier today"
        : `last visit was ${s.daysSinceLastVisit} day${s.daysSinceLastVisit === 1 ? "" : "s"} ago`,
  );
  if (s.pending > 0) parts.push(`${inrCompact(s.pending)} is pending to collect`);
  if (s.visits > 0) parts.push(`orders come on ${s.productivityPct}% of your visits`);
  const detail = parts.join(", ");
  // Simple, everyday Indian English — short sentences, no idioms. A wide
  // pool (with the stop number mixed into the hash key) keeps neighbouring
  // cards from repeating the same opener — wording only, the figures and
  // stop order come from the agent unchanged.
  const variants = [
    `This shop is stop #${s.sequence} on today's route — ${detail}. Do visit today!`,
    `Today's plan puts this shop at #${s.sequence} — ${detail}. Good time to go!`,
    `Shop #${s.sequence} on your route today — ${detail}. Please do visit!`,
    `Visit this shop at #${s.sequence} today — ${detail}. It will help your day!`,
    `On today's route this shop comes at #${s.sequence} — ${detail}. Go when you are near!`,
    `Stop #${s.sequence} for today — ${detail}. A short visit is enough!`,
    `Today this shop is at #${s.sequence} on your list — ${detail}. Do go once!`,
    `Route says #${s.sequence} for this shop — ${detail}. Visit and take the order!`,
  ];
  return variants[wordingIndex(`${s.retailerId}-${s.sequence}`, variants.length)];
}

function coachInsightLine(r: CoachRow): string {
  const sold = inrCompact(r.orderValue);
  const lead = r.topProduct ?? "";
  const gaps = (r.gapProducts ?? []).slice(0, 2);
  const gapText = gaps.join(" or ");
  // Simple, everyday Indian English — short sentences, no idioms. Wording
  // only; the figures come from the agent unchanged.
  const variants = gaps.length
    ? [
        `This shop bought ${sold} of goods in the last 30 days${lead ? `, mostly ${lead}` : ""}. They have not tried ${gapText} yet — show it today!`,
        `Good shop — ${sold} of orders in one month${lead ? ` (${lead} sells the most here)` : ""}. Today, try showing ${gapText} also!`,
        `${sold} of orders in the last 30 days${lead ? `, mostly ${lead}` : ""}. ${gapText} is not in their shop yet — do suggest it!`,
      ]
    : [
        `Very good shop — ${sold} of orders in the last 30 days, and they already buy all your top products. Keep them happy!`,
        `${sold} of orders here in just 30 days, with all your top products. A thank-you visit will be nice!`,
      ];
  return variants[wordingIndex(r.retailerId, variants.length)];
}

interface Visit {
  id: string;
  retailerId?: string;
  retailerName: string;
  address: string;
  phone: string;
  contactName?: string;
  retailerCategory: string;
  status: "planned" | "in-progress" | "productive" | "unproductive" | "store-closed" | "cancelled";
  visitType: string;
  time?: string;
  day?: string;
  createdAt?: string;
  checkInStatus?: "not-checked-in" | "checked-in-correct" | "checked-in-wrong-location";
  hasOrder?: boolean;
  orderValue?: number;
  noOrderReason?: "over-stocked" | "owner-not-available" | "store-closed" | "permanently-closed";
  distributor?: string;
  /** One AI insight line for this retailer, from the stored agent runs. */
  aiInsight?: VisitAiInsight;
}
const mockVisits: Visit[] = [{
  id: "1",
  retailerName: "Vardhman Kirana",
  address: "Indiranagar, Bangalore",
  phone: "9926612072",
  retailerCategory: "Category A",
  status: "in-progress",
  visitType: "First Visit",
  time: "10:00 AM",
  day: "Today",
  checkInStatus: "checked-in-correct",
  hasOrder: true,
  orderValue: 15000,
  distributor: "ABC Distributors"
}, {
  id: "2",
  retailerName: "Sham Kirana and General Stores",
  address: "34 A, Kharghar, Navi Mumbai, Maharashtra 410210, Karnataka",
  phone: "9926963147",
  retailerCategory: "Category B",
  status: "planned",
  visitType: "Negotiation",
  time: "2:00 PM",
  day: "Today",
  checkInStatus: "not-checked-in",
  hasOrder: false,
  distributor: "XYZ Distributors"
}, {
  id: "3",
  retailerName: "Mahesh Kirana and General Stores",
  address: "MG Road, Bangalore",
  phone: "9955551112",
  retailerCategory: "Category A",
  status: "productive",
  visitType: "First Visit",
  time: "9:00 AM",
  day: "Today",
  checkInStatus: "checked-in-correct",
  hasOrder: true,
  orderValue: 22000,
  distributor: "ABC Distributors"
}, {
  id: "4",
  retailerName: "Balaji Kiranad",
  address: "Commercial Street, Bangalore",
  phone: "9516584711",
  retailerCategory: "Category C",
  status: "unproductive",
  visitType: "Follow-up",
  time: "11:00 AM",
  day: "Today",
  checkInStatus: "checked-in-wrong-location",
  hasOrder: false,
  noOrderReason: "over-stocked",
  distributor: "PQR Distributors"
}, {
  id: "5",
  retailerName: "New Mart",
  address: "Brigade Road, Bangalore",
  phone: "9876543210",
  retailerCategory: "Category B",
  status: "store-closed",
  visitType: "Follow-up",
  time: "3:00 PM",
  day: "Today",
  checkInStatus: "checked-in-correct",
  hasOrder: false,
  noOrderReason: "store-closed",
  distributor: "ABC Distributors"
}];
const getWeekDays = (selectedWeekStart: Date) => {
  const startOfSelectedWeek = startOfWeek(selectedWeekStart, {
    weekStartsOn: 0
  }); // Start from Sunday
  const today = new Date();
  const weekDays = [];
  for (let i = 0; i < 7; i++) {
    const day = addDays(startOfSelectedWeek, i);
    const isToday = isSameDay(day, today);
    weekDays.push({
      day: format(day, 'EEE'),
      date: day.getDate().toString(),
      isToday: isToday,
      isoDate: format(day, 'yyyy-MM-dd'),
      fullDate: day
    });
  }
  return weekDays;
};
export const MyVisits = () => {
  const {
    t
  } = useTranslation();
  const { format: formatMoney } = useCurrency();
  const [searchParams] = useSearchParams();
  const [searchTerm, setSearchTerm] = useState("");

  // Read URL parameters for date and timeline
  const dateParam = searchParams.get('date');
  const timelineParam = searchParams.get('timeline');

  // Set default selected date/day immediately (avoids first-load empty state)
  const initialWeekStart = startOfWeek(dateParam ? new Date(dateParam + 'T00:00:00') : new Date(), { weekStartsOn: 0 });
  const initialWeekDays = getWeekDays(initialWeekStart);
  const initialDayInfo = dateParam 
    ? initialWeekDays.find(d => d.isoDate === dateParam) || initialWeekDays[0]
    : initialWeekDays.find(d => d.isToday) || initialWeekDays[0];

  const [selectedDay, setSelectedDay] = useState(() => initialDayInfo.day);
  const [selectedDate, setSelectedDate] = useState(() => initialDayInfo.isoDate);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [filters, setFilters] = useState<FilterOptions>({});
  const [sortOrder, setSortOrder] = useState<'recent' | 'asc' | 'desc'>('recent');
  const [selectedWeek, setSelectedWeek] = useState(initialWeekStart); // Current week start
  const [weekDays, setWeekDays] = useState(() => initialWeekDays);
  // REMOVED: Double state for plannedBeats and retailers - now use optimized hook data directly via useMemo
  const [retailerStats, setRetailerStats] = useState<Map<string, any>>(new Map());
  const [plannedDates, setPlannedDates] = useState<Set<string>>(new Set());
  const [calendarDate, setCalendarDate] = useState<Date | undefined>(() => initialDayInfo.fullDate);
  const [isCreateVisitModalOpen, setIsCreateVisitModalOpen] = useState(false);
  const [hasActivities, setHasActivities] = useState(false);
  const [isOrdersDialogOpen, setIsOrdersDialogOpen] = useState(false);
  const [ordersData, setOrdersData] = useState<any[]>([]);
  const [isTimelineOpen, setIsTimelineOpen] = useState(() => timelineParam === 'true');
  const [timelineDate, setTimelineDate] = useState<Date>(() => dateParam ? new Date(dateParam + 'T00:00:00') : new Date());
  const [timelineVisits, setTimelineVisits] = useState<any[]>([]);
  const [timelineDayStart, setTimelineDayStart] = useState<string>('08:00 AM');
  const [isVanStockOpen, setIsVanStockOpen] = useState(false);
  const [isActivityModalOpen, setIsActivityModalOpen] = useState(false);
  
  const [initialRetailerOrder, setInitialRetailerOrder] = useState<string[]>([]);
  const [pointsEarnedToday, setPointsEarnedToday] = useState(0);
  /* What this round still has to collect. Read from get_collection_worklist,
     which sources retailers.pending_amount - the same column the retailer
     card and the All Pending Payments page read - so the three agree. */
  const [collectTotal, setCollectTotal] = useState(0);
  const [collectShops, setCollectShops] = useState(0);
  const [collectOpen, setCollectOpen] = useState(false);
  const [pointsDetailsList, setPointsDetailsList] = useState<Array<{ retailerName: string; points: number; visitId: string | null }>>([]);
  const [isPointsDialogOpen, setIsPointsDialogOpen] = useState(false);
  const [showClearCacheDialog, setShowClearCacheDialog] = useState(false);
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [isGeneratingPlan, setIsGeneratingPlan] = useState(false);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const {
    user,
    userProfile
  } = useAuth();
  const navigate = useNavigate();
  const networkStatus = useConnectivity();
  const isOnline = networkStatus === 'online';
  const { permissions, hasModuleAccess, hasActionPermission, hasWidgetPermission } = useProfilePermissions();
  const { can } = usePermissions();
  
  // Permission-based visibility: if user has a security profile, filter buttons
  const hasSecurityProfile = permissions.length > 0;
  const hasFullModuleAccess = hasModuleAccess('module_my_visit');
  
  const canShowAction = (actionName: string) =>
    !hasSecurityProfile || hasFullModuleAccess || hasActionPermission(actionName);
  const canShowWidget = (widgetName: string) =>
    !hasSecurityProfile || hasFullModuleAccess || hasWidgetPermission(widgetName);
  
  const showAutoPlan = canShowAction('action_visit_auto_plan');
  const showAllBeat = canShowAction('action_visit_all_beat');
  const showRetailers = canShowAction('action_visit_retailers');
  const showSummary = canShowAction('action_visit_summary');
  const showTimeline = canShowAction('action_visit_timeline');
  const showGpsTrack = canShowAction('action_visit_gps_track');
  const showVanStock = canShowAction('action_visit_van_stock');
  const showActivity = canShowAction('action_visit_activity');
  const [overdueFollowUpCount, setOverdueFollowUpCount] = useState(0);
  useEffect(() => {
    if (!user?.id) return;
    const today = format(new Date(), 'yyyy-MM-dd');
    supabase
      .from('activity_events')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .eq('outcome', 'follow_up_needed')
      .lte('follow_up_date', today)
      .then(({ count }: any) => setOverdueFollowUpCount(count || 0));
  }, [user?.id]);
  const showTodaysProgress = canShowWidget('widget_visit_todays_progress');
  const showInsightsTarget = !hasSecurityProfile || hasModuleAccess('target_');

  // NOTE: AI Recommendations hooks moved below after plannedBeats is defined
  const { isLocationEnabled } = useLocationFeature();
  const isViewingSelf = selectedUserIds.length === 0 || (selectedUserIds.length === 1 && selectedUserIds[0] === user?.id);
  // Derive viewUserId for the hook: use the first selected non-self user, or 'self'
  const selectedViewUserId = isViewingSelf ? 'self' : selectedUserIds[0];
   const activityViewUserId = isViewingSelf ? user?.id : selectedUserIds[0];
   const { items: activityVisitCards, refresh: refreshActivityVisits } = useActivityVisits(activityViewUserId, selectedDate);
   const [detailActivity, setDetailActivity] = useState<import('@/hooks/useActivityVisits').ActivityVisitCardModel | null>(null);

  // One-time fix: Restore cancelled visits to planned if day hasn't ended
  useEffect(() => {
    const restoreCancelledVisits = async () => {
      if (!user?.id) return;
      
      const today = getLocalTodayDate();
      
      // Check if user has ended their day
      const { data: attendance } = await supabase
        .from('attendance')
        .select('check_out_time')
        .eq('user_id', user.id)
        .eq('date', today)
        .maybeSingle();
      
      // If day hasn't ended, restore cancelled visits back to planned
      if (!attendance?.check_out_time) {
        const { data: restored, error } = await supabase
          .from('visits')
          .update({ status: 'planned', updated_at: new Date().toISOString() })
          .eq('user_id', user.id)
          .eq('planned_date', today)
          .eq('status', 'cancelled')
          .select('id');
        
        // Only refresh if something actually changed (prevents wiping UI on initial load)
        if (!error && (restored?.length || 0) > 0) {
          console.log('✅ Restored cancelled visits to planned (day not ended yet)');
          invalidateData?.();
        }
      }
    };
    
    restoreCancelledVisits();
  }, [user?.id]);

  // Use optimized hook for cache-first data loading - now includes points AND progress stats!
  const {
    beatPlans: optimizedBeatPlans,
    visits: optimizedVisits,
    retailers: optimizedRetailers,
    orders: optimizedOrders,
    pointsData,
    progressStats,
    isLoading: dataLoading,
    hasLoadedOnce,
    invalidateData,
  } = useVisitsDataOptimized({
    userId: user?.id,
    selectedDate,
    viewUserId: selectedViewUserId,
  });

  // DERIVED VALUES - using useMemo to prevent double state and unnecessary re-renders
  const plannedBeats = useMemo(() => optimizedBeatPlans, [optimizedBeatPlans]);
  
  // Get current beat ID for recommendations - MUST be after plannedBeats is defined
  const currentBeatId = plannedBeats.length > 0 ? plannedBeats[0].beat_id : undefined;
  
  // AI Recommendations hooks - placed here after plannedBeats is defined
  const {
    recommendations: retailerPriorityRecs,
    loading: retailerRecsLoading,
    generateRecommendation: generateRetailerRecs,
    provideFeedback: provideRetailerFeedback
  } = useRecommendations('retailer_priority', currentBeatId);
  
  const currentBeatName = useMemo(() => {
    if (optimizedBeatPlans.length > 0) {
      return optimizedBeatPlans.map(plan => plan.beat_name).join(', ');
    }
    // FIX: Don't show "No beats planned" until data has actually loaded to prevent flicker
    return hasLoadedOnce ? "No beats planned" : "";
  }, [optimizedBeatPlans, hasLoadedOnce]);
  
  // Track transformed retailers per date to prevent flash-to-0 during same-date sync.
  // Raw database rows must never enter this cache because the visit list expects
  // fields such as retailerName rather than name.
  const prevRetailersRef = React.useRef<{ user: string; date: string; items: any[] }>({
    user: selectedViewUserId,
    date: selectedDate,
    items: [],
  });

  // AI Retailer Insight — from Retailer Overview + Payments figures only.
  const insightTargets = useMemo(
    () => (optimizedRetailers ?? []).map((r: any) => ({ id: String(r.id), name: r.name || "This store" })),
    [optimizedRetailers],
  );
  const retailerInsightByRetailer = useRetailerInsights(insightTargets);

  // Visit Optimiser (today's scored stops) and Sales
  // Coach (per-retailer 30d product mix), consumed from their stored runs
  // (display only — the hooks own any run policy, this page never triggers).
  // When viewing self on today, the FULL displayed retailer set is passed
  // (all retailers of the day's planned beats, not just those with visit
  // rows) so the optimiser routes everything the list shows and refreshes
  // as soon as a retailer/beat is added to or removed from the day's plan.
  const expectedRouteRetailerIds = useMemo(() => {
    if (!isViewingSelf || selectedDate !== getLocalTodayDate()) return null;
    // The COMPLETE displayed set, uncapped — the optimizer's candidate-set
    // invariant is that it routes every retailer on this list.
    return [...new Set(optimizedRetailers.map((r: any) => String(r.id)).filter(Boolean))].sort();
  }, [isViewingSelf, selectedDate, optimizedRetailers]);
  const {
    stops: routeStops,
    totalKm: routeTotalKm,
    routeNote,
    loading: routeLoading,
  } = useVisitOptimizerInsights(expectedRouteRetailerIds);
  const { rows: coachRows } = useSalesCoachInsights();

  // "Suggest Route" state: when applied, the retailer list is re-arranged
  // into the Visit Optimiser's stop order (display-only — nothing is written
  // to the database). Remembered per day for this session.
  const [routeApplied, setRouteApplied] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(`visit_route_applied_${getLocalTodayDate()}`) === "1";
    } catch {
      return false;
    }
  });
  const applyRouteOrder = useCallback((on: boolean) => {
    setRouteApplied(on);
    try {
      const key = `visit_route_applied_${getLocalTodayDate()}`;
      if (on) sessionStorage.setItem(key, "1");
      else sessionStorage.removeItem(key);
    } catch { /* ignore */ }
  }, []);
  const stopByRetailer = useMemo(() => {
    const map = new Map<string, RouteStop>();
    routeStops.forEach((s) => {
      if (s.retailerId) map.set(String(s.retailerId), s);
    });
    return map;
  }, [routeStops]);
  const coachByRetailer = useMemo(() => {
    const map = new Map<string, CoachRow>();
    coachRows.forEach((r) => {
      if (r.retailerId) map.set(String(r.retailerId), r);
    });
    return map;
  }, [coachRows]);

  // Process retailers from optimized data - single source of truth
  const retailers = useMemo(() => {
    // SAFETY: Never return [] if we previously had retailers.
    // optimizedRetailers can momentarily be [] during any hook re-sync cycle.
    // Returning [] causes the entire visit list to vanish. Use previous value instead.
    // Key by both user and date so switching to a subordinate doesn't show your list.
    if (optimizedRetailers.length === 0) {
      if (
        prevRetailersRef.current.user === selectedViewUserId &&
        prevRetailersRef.current.date === selectedDate &&
        prevRetailersRef.current.items.length > 0
      ) {
        console.log('[MyVisits] optimizedRetailers temporarily empty — using previous', prevRetailersRef.current.items.length);
        return prevRetailersRef.current.items;
      }
      return [];
    }
    
    // CRITICAL FIX: Filter visits and orders by selectedDate to prevent stale data
    const dateFilteredVisits = optimizedVisits.filter(v => v.planned_date === selectedDate);
    const dateFilteredOrders = optimizedOrders.filter(o => o.order_date === selectedDate);
    
    // Warn if there are visits from wrong dates (indicates a cache/state issue)
    const wrongDateVisits = optimizedVisits.filter(v => v.planned_date !== selectedDate);
    if (wrongDateVisits.length > 0) {
      console.warn(`[MyVisits] ⚠️ ${wrongDateVisits.length} visits with wrong dates in state, expected: ${selectedDate}`);
    }
    
    const transformedRetailers = optimizedRetailers.map(retailer => {
      // Get the BEST visit for this retailer (handles duplicates)
      const retailerVisits = dateFilteredVisits.filter(v => v.retailer_id === retailer.id);
      const getVisitTime = (v: any) => new Date(v.updated_at || v.created_at || 0).getTime();
      const bestByTime = (arr: any[]) => arr.reduce((latest, cur) => (getVisitTime(cur) > getVisitTime(latest) ? cur : latest));

      const visit = retailerVisits.length > 0 ? (() => {
        const productiveVisits = retailerVisits.filter(v => v.status === 'productive');
        if (productiveVisits.length > 0) return bestByTime(productiveVisits);

        const unproductiveVisits = retailerVisits.filter(v => v.status === 'unproductive' || !!v.no_order_reason);
        if (unproductiveVisits.length > 0) return bestByTime(unproductiveVisits);

        return bestByTime(retailerVisits);
      })() : null;
      
      const orders = dateFilteredOrders.filter(o => o.retailer_id === retailer.id);
      const totalOrderValue = orders.reduce((sum, o) => sum + (o.total_amount || 0), 0);
      const hasOrder = orders.length > 0;

      // Teammate activity (shared beats): the most recent teammate visit/order on this retailer
      const teammateVisit = retailerVisits
        .filter((v: any) => v?._source === 'teammate')
        .sort((a: any, b: any) => getVisitTime(b) - getVisitTime(a))[0];
      const teammateOrders = orders.filter((o: any) => o?._source === 'teammate');
      const ownOrders = orders.filter((o: any) => o?._source !== 'teammate');
      const teammateOrderValue = teammateOrders.reduce((s: number, o: any) => s + (o.total_amount || 0), 0);
      const teammateActor = (teammateVisit as any)?._actor || (teammateOrders[0] as any)?._actor;
      const teammateActivity = teammateActor
        ? {
            userId: teammateActor.user_id as string,
            name: teammateActor.name as string,
            hasOrder: teammateOrders.length > 0,
            orderValue: teammateOrderValue,
            visitTime: teammateVisit?.check_in_time || teammateVisit?.updated_at || teammateVisit?.created_at,
            ownActivity: ownOrders.length > 0 || retailerVisits.some((v: any) => v?._source !== 'teammate'),
          }
        : undefined;

      // Status priority: hasOrder (productive) > actual visit.status > planned
      let status: 'planned' | 'in-progress' | 'productive' | 'unproductive' | 'store-closed' | 'cancelled';
      if (hasOrder) {
        status = 'productive';
      } else if (visit?.status) {
        status = visit.status as typeof status;
      } else {
        status = 'planned';
      }
      
      // One AI insight per card: the Retailer Overview/Payments insight only
      // (same rules for new and existing retailers — no newcomer pitch line;
      // stores without a qualifying insight show no banner at all).
      const rid = String(retailer.id);
      const retailerInsightLine = retailerInsightByRetailer.get(rid);
      // Stop ranks are day-specific — only meaningful when viewing today.
      const stop = selectedDate === getLocalTodayDate() ? stopByRetailer.get(rid) : undefined;
      const coach = coachByRetailer.get(rid);
      // Route/coach banners intentionally hidden: stores without a qualifying
      // Retailer Insight show no banner at all.
      void stop; void coach;
      const aiInsight: VisitAiInsight | undefined = retailerInsightLine
        ? { kind: "retailer", line: retailerInsightLine }
        : undefined;

      return {
        id: retailer.id,
        retailerId: retailer.id,
        retailerName: retailer.name || '',
        address: retailer.address || '',
        phone: retailer.phone || '',
        contactName: retailer.contact_name || '',
        retailerCategory: retailer.category || '',
        status,
        visitType: visit?.visit_type || 'Regular Visit',
        createdAt: retailer.created_at || undefined,
        aiInsight,
        visitId: visit?.id,
        hasOrder,
        orderValue: totalOrderValue,
        visitStatus: visit?.status,
        noOrderReason: visit?.no_order_reason,
        distributor: retailer.parent_name,
        priority: retailer.potential,
        retailerLat: retailer.latitude != null ? Number(retailer.latitude) : undefined,
        retailerLng: retailer.longitude != null ? Number(retailer.longitude) : undefined,
        pendingAmount: retailer.pending_amount || 0, // Include pending_amount from hook
        beatId: retailer.beat_id || undefined,
        teammateActivity,
        isCarryForward: !!(visit as any)?.is_carry_forward,
        carriedFromDate: (visit as any)?.carried_from_date || undefined,
        isRescheduled: !!(visit as any)?.is_rescheduled,
        rescheduledFromDate: (visit as any)?.rescheduled_from_date || undefined,
        pendingSync: !!(retailer as any)?._pendingSync,
      };
    });

    // Pending-sync (offline-created) retailers float to the top so the user
    // can act on them immediately without waiting for the network round-trip.
    transformedRetailers.sort((a: any, b: any) => {
      const ap = a.pendingSync ? 1 : 0;
      const bp = b.pendingSync ? 1 : 0;
      return bp - ap;
    });

    // Store only the transformed shape, scoped to this date. Deferring avoids
    // mutating a ref during render while retaining the same-date anti-flicker behavior.
    Promise.resolve().then(() => {
      prevRetailersRef.current = { user: selectedViewUserId, date: selectedDate, items: transformedRetailers };
    });
    return transformedRetailers;
  }, [optimizedRetailers, optimizedVisits, optimizedOrders, selectedDate, selectedViewUserId, retailerInsightByRetailer, stopByRetailer, coachByRetailer]);

  // Warm the AI Pitch Suggestions cache for the day's retailers as soon as
  // they appear in the visits list, so the Order Entry card renders
  // instantly instead of loading on open. Best-effort background work —
  // same endpoint, same cache the card uses, no logic change server-side.
  useEffect(() => {
    if (!isViewingSelf || !user?.id) return;
    const ids = retailers.map((r: any) => String(r.id)).filter(Boolean);
    if (ids.length) void prefetchPitchSuggestions(ids);
  }, [retailers, isViewingSelf, user?.id]);

  // REMOVED: Don't clear retailers/beats on date change - causes flickering
  // The smart update in useVisitsDataOptimized handles this now
  // Data will update only when there's actual new data
 
  // Ref to always have the latest invalidateData function (prevents stale closures)
  const invalidateDataRef = useRef(invalidateData);
  useEffect(() => {
    invalidateDataRef.current = invalidateData;
  }, [invalidateData]);

  // REMOVED: Auto-refresh disabled to prevent UI flickering
  // Data is loaded once on mount and updated only when explicit actions occur
  // (order placed, no-order submitted, etc.)

  // Update points from optimized hook
  useEffect(() => {
    if (pointsData) {
      setPointsEarnedToday(pointsData.total);
      
      const detailsList = Array.from(pointsData.byRetailer.values())
        .map(item => ({
          retailerName: item.name,
          points: item.points,
          visitId: item.visitId
        }))
        .sort((a, b) => b.points - a.points);
      
      setPointsDetailsList(detailsList);
    }
  }, [pointsData]);

  // REMOVED: Old useEffect that synced to local state - now using useMemo for single source of truth
  // The retailers, plannedBeats, and currentBeatName are now computed via useMemo above

  // Prefetch products in background after initial data loads for faster Order Entry
  useEffect(() => {
    if (!dataLoading && optimizedRetailers.length > 0) {
      console.log('📦 Scheduling product prefetch for faster Order Entry...');
      schedulePrefetch(1000); // Prefetch after 1 second
    }
  }, [dataLoading, optimizedRetailers.length]);

  // Initialize selected day to today
  useEffect(() => {
    const today = weekDays.find(d => d.isToday);
    if (today && !selectedDay) {
      setSelectedDay(today.day);
      setSelectedDate(today.isoDate);
    }
  }, [weekDays, selectedDay]);

  // Update week days when selected week changes
  useEffect(() => {
    setWeekDays(getWeekDays(selectedWeek));
  }, [selectedWeek]);

  // REMOVED: Real-time subscriptions disabled to prevent UI flickering
  // Data updates happen when user navigates back to this page or explicitly refreshes

  // Points are now loaded in useVisitsDataOptimized hook - no separate fetch needed!

  // Load week plan markers for calendar
  useEffect(() => {
    if (!user) return;
    const loadWeekPlans = async () => {
      try {
        const startIso = weekDays[0]?.isoDate;
        const endIso = weekDays[weekDays.length - 1]?.isoDate;
        if (!startIso || !endIso) return;
        
        const effectiveUserId = isViewingSelf ? user.id : selectedUserIds[0];
        if (!effectiveUserId) return;
        const {
          data,
          error
        } = await supabase.from('beat_plans').select('plan_date').eq('user_id', effectiveUserId).gte('plan_date', startIso).lte('plan_date', endIso);
        
        if (error) throw error;
        setPlannedDates(new Set((data || []).map((d: any) => d.plan_date)));
      } catch (err) {
        if (!shouldSuppressError(err)) {
          console.error('Error loading week plans:', err);
        }
      }
    };
    loadWeekPlans();
  }, [user, weekDays, isViewingSelf, selectedUserIds]);
  // Removed - now using useVisitsDataOptimized hook for better performance
  // Calculate the effective user ID for timeline queries
  const timelineTargetUserId = user?.id;

  const loadTimelineVisits = async (date: Date, targetUserId: string) => {
    if (!targetUserId) return;
    try {
      const dateStr = format(date, 'yyyy-MM-dd');

      // Get attendance data for day start time
      const {
        data: attendance
      } = await supabase.from('attendance').select('check_in_time').eq('user_id', targetUserId).eq('date', dateStr).maybeSingle();
      if (attendance?.check_in_time) {
        setTimelineDayStart(format(new Date(attendance.check_in_time), 'hh:mm a'));
      } else {
        setTimelineDayStart('Not checked in');
      }

      // Check if this date has a joint sales visit
      const { data: beatPlan } = await supabase
        .from('beat_plans')
        .select('id, joint_sales_manager_id')
        .eq('user_id', targetUserId)
        .eq('plan_date', dateStr)
        .maybeSingle();

      const hasJointSales = !!beatPlan?.joint_sales_manager_id;
      let jointSalesFeedbackMap = new Map<string, boolean>();
      
      if (hasJointSales && beatPlan?.id) {
        // Check which retailers have joint sales feedback
        const { data: feedbacks } = await supabase
          .from('joint_sales_feedback')
          .select('retailer_id')
          .eq('beat_plan_id', beatPlan.id);
        
        feedbacks?.forEach(f => {
          jointSalesFeedbackMap.set(f.retailer_id, true);
        });
      }

      // Get ALL visits for the selected date (both checked in and not)
      const {
        data: visits,
        error
      } = await supabase.from('visits').select(`
          id,
          retailer_id,
          check_in_time,
          check_out_time,
          check_in_address,
          status,
          no_order_reason,
          skip_check_in_time,
          updated_at
        `).eq('user_id', targetUserId).eq('planned_date', dateStr);
      if (error) throw error;

      // Get retailer details for these visits
      const retailerIds = (visits || []).map(v => v.retailer_id);
      if (retailerIds.length === 0) {
        setTimelineVisits([]);
        return;
      }
      const {
        data: retailers,
        error: retailersError
      } = await supabase.from('retailers').select('id, name, address').in('id', retailerIds);
      if (retailersError) throw retailersError;
      const retailerMap = new Map(retailers?.map(r => [r.id, {
        name: r.name,
        address: r.address
      }]));

      // Get order details with created_at for these visits
      const dateStart = new Date(dateStr);
      dateStart.setHours(0, 0, 0, 0);
      const dateEnd = new Date(dateStr);
      dateEnd.setHours(23, 59, 59, 999);
      const {
        data: orders,
        error: ordersError
      } = await supabase.from('orders').select('retailer_id, total_amount, created_at, order_items!order_items_order_id_fkey(quantity)').eq('user_id', targetUserId).eq('status', 'confirmed').in('retailer_id', retailerIds).gte('created_at', dateStart.toISOString()).lte('created_at', dateEnd.toISOString());
      if (ordersError) throw ordersError;

      // Fetch retailer_visit_logs for accurate time tracking
      const { data: visitLogs } = await supabase
        .from('retailer_visit_logs')
        .select('retailer_id, start_time, end_time, time_spent_seconds')
        .eq('user_id', targetUserId)
        .eq('visit_date', dateStr)
        .in('retailer_id', retailerIds);

      // Create visit logs map (using latest log per retailer)
      const visitLogsMap = new Map();
      (visitLogs || []).forEach(log => {
        const existing = visitLogsMap.get(log.retailer_id);
        if (!existing || new Date(log.start_time) > new Date(existing.start_time)) {
          visitLogsMap.set(log.retailer_id, log);
        }
      });

      // Create order map with created_at time
      const orderMap = new Map();
      (orders || []).forEach(order => {
        const existing = orderMap.get(order.retailer_id);
        if (!existing || new Date(order.created_at) < new Date(existing.created_at)) {
          // Keep earliest order time for this retailer
          orderMap.set(order.retailer_id, {
            value: (existing?.value || 0) + Number(order.total_amount || 0),
            quantity: (existing?.quantity || 0) + (order.order_items?.reduce((sum: number, item: any) => sum + (item.quantity || 0), 0) || 0),
            created_at: existing?.created_at ? (new Date(order.created_at) < new Date(existing.created_at) ? order.created_at : existing.created_at) : order.created_at
          });
        } else {
          existing.value += Number(order.total_amount || 0);
          existing.quantity += order.order_items?.reduce((sum: number, item: any) => sum + (item.quantity || 0), 0) || 0;
          orderMap.set(order.retailer_id, existing);
        }
      });

      // Get feedback data
      const {
        data: feedbacks,
        error: feedbackError
      } = await supabase.from('retailer_feedback').select('retailer_id, created_at').eq('user_id', targetUserId).in('retailer_id', retailerIds).gte('created_at', dateStart.toISOString()).lte('created_at', dateEnd.toISOString());
      
      const feedbackMap = new Map();
      (feedbacks || []).forEach(feedback => {
        const existing = feedbackMap.get(feedback.retailer_id);
        if (!existing || new Date(feedback.created_at) < new Date(existing)) {
          feedbackMap.set(feedback.retailer_id, feedback.created_at);
        }
      });

      // Transform visits to timeline format with activity time
      const timelineData = (visits || []).map(visit => {
        const retailer = retailerMap.get(visit.retailer_id);
        const order = orderMap.get(visit.retailer_id);
        const feedbackTime = feedbackMap.get(visit.retailer_id);
        const hasJointFeedback = jointSalesFeedbackMap.has(visit.retailer_id);
        const visitLog = visitLogsMap.get(visit.retailer_id);
        
        // Determine activity time based on what action was taken
        let activityTime = null;
        
        if (order?.created_at) {
          // If order exists, use order creation time
          activityTime = order.created_at;
        } else if (visit.no_order_reason && visit.updated_at) {
          // If no order reason exists, use visit updated time
          activityTime = visit.updated_at;
        } else if (feedbackTime) {
          // If feedback exists, use feedback time
          activityTime = feedbackTime;
        }

        // Use visit log times if available, otherwise fallback to visit times
        const effectiveCheckIn = visitLog?.start_time || visit.check_in_time || visit.skip_check_in_time;
        const effectiveCheckOut = visitLog?.end_time || visit.check_out_time;
        
        return {
          id: visit.id,
          retailer_name: retailer?.name || 'Unknown',
          check_in_time: effectiveCheckIn,
          check_out_time: effectiveCheckOut,
          check_in_address: visit.check_in_address || retailer?.address || 'Address not available',
          status: visit.status,
          order_value: order?.value || 0,
          order_quantity: order?.quantity || 0,
          no_order_reason: visit.no_order_reason,
          activity_time: activityTime,
          is_planned: !effectiveCheckIn, // Flag for planned visits
          is_joint_sales: hasJointSales && hasJointFeedback,
          time_spent_seconds: visitLog?.time_spent_seconds || null
        };
      })
      // Filter to only show visits with an activity (order, no_order_reason, or feedback)
      .filter(v => v.activity_time !== null)
      // Sort by activity time (when the transaction happened) in ascending order
      .sort((a, b) => {
        return new Date(a.activity_time).getTime() - new Date(b.activity_time).getTime();
      });
      
      setTimelineVisits(timelineData);
    } catch (error) {
      console.error('Error loading timeline visits:', error);
      toast.error(t('visits.timelineLoadFailed'));
    }
  };

  // Load timeline visits when date changes or selected user changes
  useEffect(() => {
    if (isTimelineOpen && timelineTargetUserId) {
      loadTimelineVisits(timelineDate, timelineTargetUserId);
    }
  }, [timelineDate, isTimelineOpen, timelineTargetUserId]);
  const loadAllVisitsForDate = async (date: string, beatPlans: any[] = optimizedBeatPlans, preserveOrder: boolean = false) => {
    if (!user) return;
    try {
      // Check if this is a future date
      const selectedDateObj = new Date(date);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      selectedDateObj.setHours(0, 0, 0, 0);
      const isFutureDate = selectedDateObj > today;

      // Get planned beat IDs
      const plannedBeatIds = beatPlans.map(plan => plan.beat_id);

      let visits: any[] = [];
      let plannedRetailersData: any[] = [];

      // Try online first, fallback to cache for visits and retailers
      try {
        const [visitsResult, plannedRetailersResult] = await Promise.all([
          supabase.from('visits').select('*').eq('user_id', user.id).eq('planned_date', date),
          plannedBeatIds.length > 0 
            ? supabase.from('retailers').select('id').in('beat_id', plannedBeatIds)
            : Promise.resolve({ data: [], error: null })
        ]);

        if (visitsResult.error) throw visitsResult.error;
        visits = visitsResult.data || [];
        plannedRetailersData = plannedRetailersResult.data || [];

        // Cache ONLY today's visits (not historical data)
        const today = new Date().toISOString().split('T')[0];
        if (date === today) {
          for (const visit of visits) {
            await offlineStorage.save(STORES.VISITS, visit);
          }
          console.log('[MyVisits] ✅ Cached today\'s visits only');
        }
      } catch (error) {
        if (shouldSuppressError(error)) {
          // Load from cache when offline
          console.log('📦 Loading visits and retailers from cache');
          const cachedVisits = await offlineStorage.getAll(STORES.VISITS);
          visits = cachedVisits.filter((v: any) => 
            v.user_id === user.id && v.planned_date === date
          );
          
          const cachedRetailers = await offlineStorage.getAll(STORES.RETAILERS);
          plannedRetailersData = cachedRetailers.filter((r: any) =>
            plannedBeatIds.includes(r.beat_id)
          );
        } else {
          throw error;
        }
      }

      // Get all retailer IDs (visits + planned beats)
      const visitRetailerIds = visits.map(v => v.retailer_id);
      const allRetailerIds = new Set([...visitRetailerIds]);
      
      if (plannedRetailersData) {
        plannedRetailersData.forEach(r => allRetailerIds.add(r.id));
      }

      if (allRetailerIds.size === 0) {
        // SAFETY: Don't early-return if we have planned beats but retailers haven't loaded yet.
        // This was causing stats to clear when beatPlans hadn't synced yet.
        // Only return early if there are truly no planned beats AND no visit retailers.
        const hasBeatPlans = plannedBeatIds.length > 0;
        if (!hasBeatPlans) {
          setRetailerStats(new Map());
          setInitialRetailerOrder([]);
        }
        // If hasBeatPlans but allRetailerIds is 0 — retailers still loading, don't clear
        return;
      }

      // Prepare date range for orders query
      const dateStart = new Date(date);
      dateStart.setHours(0, 0, 0, 0);
      const dateEnd = new Date(date);
      dateEnd.setHours(23, 59, 59, 999);

      let retailersData: any[] = [];
      let ordersForDate: any[] = [];
      let allOrders: any[] = [];
      let allVisits: any[] = [];

      // Try online first, fallback to cache
      try {
        const [retailersResult, ordersForDateResult, allOrdersResult, allVisitsResult] = await Promise.all([
          supabase.from('retailers').select('*').in('id', Array.from(allRetailerIds)),
          !isFutureDate 
            ? // No user_id filter — RLS includes teammate orders on shared beats
          supabase.from('orders')
                .select('id, retailer_id, total_amount, created_at')
                .in('status', ['confirmed', 'delivered'])
                .in('retailer_id', Array.from(allRetailerIds))
                .gte('created_at', dateStart.toISOString())
                .lte('created_at', dateEnd.toISOString())
            : Promise.resolve({ data: [], error: null }),
          !isFutureDate
            ? // No user_id filter — includes all orders on shared beats
          supabase.from('orders')
                .select('retailer_id, total_amount, created_at')
                .in('status', ['confirmed', 'delivered'])
                .in('retailer_id', Array.from(allRetailerIds))
                .lte('created_at', date + 'T23:59:59.999Z')
            : Promise.resolve({ data: [], error: null }),
          !isFutureDate
            ? supabase.from('visits')
                .select('retailer_id, planned_date')
                .eq('user_id', user.id)
                .in('retailer_id', Array.from(allRetailerIds))
                .lte('planned_date', date)
            : Promise.resolve({ data: [], error: null })
        ]);

        if (retailersResult.error) throw retailersResult.error;
        
        retailersData = retailersResult.data || [];
        ordersForDate = ordersForDateResult.data || [];
        allOrders = allOrdersResult.data || [];
        allVisits = allVisitsResult.data || [];

        // Cache retailers for offline use
        for (const retailer of retailersData) {
          await offlineStorage.save(STORES.RETAILERS, retailer);
        }
      } catch (error) {
        if (shouldSuppressError(error)) {
          // Load from cache when offline
          console.log('📦 Loading retailers from cache');
          const cachedRetailers = await offlineStorage.getAll(STORES.RETAILERS);
          retailersData = cachedRetailers.filter((r: any) =>
            allRetailerIds.has(r.id)
          );
          
          // For offline, we can't get orders, so set empty arrays
          ordersForDate = [];
          allOrders = [];
          allVisits = [];
        } else {
          throw error;
        }
      }

      // Create retailer map
      const retailerMap = new Map();
      retailersData.forEach(retailer => {
        retailerMap.set(retailer.id, retailer);
      });

      // Create visit map
      const visitMap = new Map();
      visits.forEach(visit => {
        visitMap.set(visit.retailer_id, visit);
      });

      // Calculate order totals by retailer for current date
      const totalsByRetailer = new Map<string, number>();
      ordersForDate.forEach(o => {
        if (!o.retailer_id) return;
        totalsByRetailer.set(o.retailer_id, (totalsByRetailer.get(o.retailer_id) || 0) + Number(o.total_amount || 0));
      });

      // Calculate historical stats per retailer
      const statsMap = new Map();
      if (!isFutureDate) {
        allRetailerIds.forEach(retailerId => {
          const retailerOrders = allOrders.filter(o => o.retailer_id === retailerId);
          const retailerVisits = allVisits.filter(v => v.retailer_id === retailerId);
          const totalSales = retailerOrders.reduce((sum, o) => sum + Number(o.total_amount || 0), 0);
          const avgSales = retailerOrders.length > 0 ? totalSales / retailerOrders.length : 0;
          const visitCount = retailerVisits.length;

          // Get last visit date
          const retailer = retailerMap.get(retailerId);
          const lastVisitDate = retailer?.last_visit_date;
          const daysSinceLastVisit = lastVisitDate ? differenceInDays(new Date(date), new Date(lastVisitDate)) : null;
          statsMap.set(retailerId, {
            avgSales,
            visitCount,
            daysSinceLastVisit,
            totalSales
          });
        });
      } else {
        // For future dates, initialize empty stats
        allRetailerIds.forEach(retailerId => {
          statsMap.set(retailerId, {
            avgSales: 0,
            visitCount: 0,
            daysSinceLastVisit: null,
            totalSales: 0
          });
        });
      }
      setRetailerStats(statsMap);

      // Determine the order of retailer IDs to use
      let orderedRetailerIds: string[];
      if (preserveOrder && initialRetailerOrder.length > 0) {
        // Use existing order and append any new retailers at the end
        const existingIds = new Set(initialRetailerOrder);
        const newIds = Array.from(allRetailerIds).filter(id => !existingIds.has(id));
        orderedRetailerIds = [...initialRetailerOrder.filter(id => allRetailerIds.has(id)), ...newIds];
      } else {
        // First load or order reset - use database order
        orderedRetailerIds = Array.from(allRetailerIds);
        setInitialRetailerOrder(orderedRetailerIds);
      }

      // Transform retailers into visit format using the ordered list
      const transformedRetailers = orderedRetailerIds.map(retailerId => {
        const retailer = retailerMap.get(retailerId);
        if (!retailer) return null;
        const visit = visitMap.get(retailerId);
        // For future dates, orderTotal should always be 0
        const orderTotal = isFutureDate ? 0 : totalsByRetailer.get(retailerId) || 0;
        const hasOrder = orderTotal > 0;
        const hasCheckIn = visit?.check_in_time;

        // Determine if this is unplanned (has visit but retailer not in planned beats)
        const isPlanned = plannedBeatIds.includes(retailer.beat_id);
        const visitType = visit && !isPlanned ? 'Unplanned Visit' : 'Regular Visit';

        // Only show retailers that either have a visit or are in planned beats
        if (!visit && !isPlanned) return null;
        
        // CRITICAL: Use the ACTUAL status from database/visit record
        // Order of priority: hasOrder (productive) > actual visit.status > planned (only if no visit exists)
        let status: 'planned' | 'in-progress' | 'productive' | 'unproductive' | 'store-closed' | 'cancelled';
        if (hasOrder) {
          status = 'productive';
        } else if (visit?.status) {
          // Use the actual status from database - DO NOT override with 'planned'
          status = visit.status as typeof status;
        } else {
          // Only default to 'planned' if there's no visit record at all
          status = 'planned';
        }
        return {
          id: visit?.id || retailerId,
          retailerId: retailer.id,
          retailerName: retailer.name,
          address: retailer.address,
          phone: retailer.phone || '',
          contactName: retailer.contact_name || '',
          retailerCategory: retailer.category || '',
          priority: retailer.priority || 'medium',
          status,
          visitType,
          day: 'Today',
          createdAt: retailer.created_at || undefined,
          checkInStatus: hasCheckIn ? 'checked-in' as const : 'not-checked-in' as const,
          hasOrder,
          orderValue: orderTotal,
          retailerLat: retailer.latitude != null ? Number(retailer.latitude) : undefined,
          retailerLng: retailer.longitude != null ? Number(retailer.longitude) : undefined,
          lastVisitDate: retailer.last_visit_date,
          checkInTime: visit?.check_in_time,
          checkOutTime: visit?.check_out_time,
          noOrderReason: visit?.no_order_reason
        };
      }).filter(Boolean);
      // NOTE: retailers is now derived via useMemo from optimized hook - legacy function no longer sets retailers
      // If needed in future, call invalidateData() to trigger hook refresh
    } catch (error) {
      console.error('Error loading visits for date:', error);
    }
  };
  // Backdated-order gating for calendar selection
  const [backdateCfg, setBackdateCfg] = useState<{ enabled: boolean; requireReason: boolean; mode: 'direct' | 'approval'; maxDays: number }>({ enabled: false, requireReason: true, mode: 'direct', maxDays: 0 });
  const [backdateApprovalPrompt, setBackdateApprovalPrompt] = useState<{ isoDate: string } | null>(null);
  const [backdateApprovalReason, setBackdateApprovalReason] = useState('');
  const [backdateApprovalSubmitting, setBackdateApprovalSubmitting] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from('operations_config')
        .select('backdate_enabled, backdate_require_reason, backdate_mode, backdate_max_days')
        .eq('id', 1)
        .maybeSingle();
      if (!cancelled && data) {
        setBackdateCfg({
          enabled: !!data.backdate_enabled,
          requireReason: data.backdate_require_reason !== false,
          mode: (data.backdate_mode === 'approval' ? 'approval' : 'direct'),
          maxDays: Number(data.backdate_max_days ?? 0),
        });
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const applyBackdateContext = useCallback(async (isoDate: string): Promise<boolean> => {
    const today = getLocalTodayDate();
    if (isoDate >= today) {
      try { sessionStorage.removeItem('backdated_order_context'); } catch {}
      return true;
    }
    // Past date selected. Only intercept if the feature is on; the RPC is the
    // authoritative permission check, so freshly changed role permissions work
    // even before client permission caches refresh.
    if (!backdateCfg.enabled) {
      try { sessionStorage.removeItem('backdated_order_context'); } catch {}
      return true;
    }
    try {
      const { data, error } = await supabase.rpc('can_backdate_order' as any, { p_date: isoDate });
      if (error) throw error;
      if (data === true) {
        try {
          sessionStorage.setItem('backdated_order_context', JSON.stringify({
            date: isoDate,
            requireReason: backdateCfg.requireReason,
          }));
        } catch {}
        return true;
      }
      // Not directly allowed. Clear any stale context so past date is view-only.
      try { sessionStorage.removeItem('backdated_order_context'); } catch {}
      // In approval mode, still surface the request dialog, but allow viewing.
      if (backdateCfg.mode === 'approval') {
        setBackdateApprovalReason('');
        setBackdateApprovalPrompt({ isoDate });
      } else {
        toast.info(t('visits.backdateNotAllowed'));
      }
      return true;
    } catch (e: any) {
      try { sessionStorage.removeItem('backdated_order_context'); } catch {}
      toast.info(t('visits.backdateUnverified'));
      return true;
    }
  }, [backdateCfg]);

  // Keep the backdate context in step with the date being viewed, however it
  // was reached — hand-picked, deep link, or returning from the cart with
  // ?date= after a backdated order. A past date with a context already
  // validated for it is left alone (so the post-order return trip doesn't
  // re-run the RPC); a past date without one gets validated; any other date
  // makes a lingering past-date context stale, so it is dropped.
  useEffect(() => {
    const today = getLocalTodayDate();
    if (selectedDate >= today) {
      try { sessionStorage.removeItem('backdated_order_context'); } catch {}
      return;
    }
    try {
      const raw = sessionStorage.getItem('backdated_order_context');
      if (raw && JSON.parse(raw)?.date === selectedDate) return;
    } catch {}
    applyBackdateContext(selectedDate);
  }, [selectedDate, applyBackdateContext]);

  const submitBackdateApprovalRequest = useCallback(async () => {
    if (!backdateApprovalPrompt) return;
    const iso = backdateApprovalPrompt.isoDate;
    const reason = backdateApprovalReason.trim();
    if (backdateCfg.requireReason && !reason) {
      toast.error(t('visits.provideReason'));
      return;
    }
    setBackdateApprovalSubmitting(true);
    try {
      const { error } = await supabase.rpc('request_backdate' as any, { p_date: iso, p_reason: reason || null });
      if (error) throw error;
      toast.success(t('visits.requestSent'));
      setBackdateApprovalPrompt(null);
      setBackdateApprovalReason('');
    } catch (e: any) {
      toast.error(e?.message || t('visits.requestFailed'));
    } finally {
      setBackdateApprovalSubmitting(false);
    }
  }, [backdateApprovalPrompt, backdateApprovalReason, backdateCfg.requireReason]);

  const isBackdateAllowedForDate = useCallback((isoDate: string): boolean => {
    const today = getLocalTodayDate();
    if (isoDate >= today) return true;
    // Honor an already-validated backdate context for this date.
    try {
      const raw = sessionStorage.getItem('backdated_order_context');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.date === isoDate) return true;
      }
    } catch {}
    // Fallback: config + permission + window check.
    if (!backdateCfg.enabled) return false;
    if (!can('order_backdate', 'create')) return false;
    const minDate = new Date(today);
    minDate.setDate(minDate.getDate() - Math.max(0, backdateCfg.maxDays));
    return new Date(`${isoDate}T00:00:00`) >= minDate;
  }, [backdateCfg, can]);

  const handleDayChange = async (day: string) => {
    const dayInfo = weekDays.find(d => d.day === day);
    if (!dayInfo) { setSelectedDay(day); return; }
    const ok = await applyBackdateContext(dayInfo.isoDate);
    if (!ok) return;
    setSelectedDay(day);
    setSelectedDate(dayInfo.isoDate);
  };
  const handleCalendarSelect = async (date: Date | undefined) => {
    if (!date) return;
    const weekStart = startOfWeek(date, { weekStartsOn: 0 });
    const newWeekDays = getWeekDays(weekStart);
    const selectedDayInfo = newWeekDays.find(d => isSameDay(d.fullDate, date));
    const iso = selectedDayInfo?.isoDate ?? toLocalISODate(date);
    const ok = await applyBackdateContext(iso);
    if (!ok) return;
    setCalendarDate(date);
    setSelectedWeek(weekStart);
    if (selectedDayInfo) {
      setSelectedDay(selectedDayInfo.day);
      setSelectedDate(selectedDayInfo.isoDate);
    }
  };
  const navigateWeek = async (direction: 'prev' | 'next') => {
    const newWeek = direction === 'prev' ? subWeeks(selectedWeek, 1) : addWeeks(selectedWeek, 1);
    const newWeekDays = getWeekDays(newWeek);
    const sameWeekdayIndex = weekDays.findIndex(d => d.day === selectedDay);
    const targetDay = newWeekDays[sameWeekdayIndex] || newWeekDays[0];

    const ok = await applyBackdateContext(targetDay.isoDate);
    if (!ok) return;

    setSelectedWeek(newWeek);
    setCalendarDate(newWeek);
    setSelectedDay(targetDay.day);
    setSelectedDate(targetDay.isoDate);
  };

  const handleAutoGeneratePlan = () => {
    if (!user?.id) return;
    // Preview-first flow: open the editor so the user can review/edit before saving.
    navigate('/auto-plan-preview');
  };

  // Extract unique categories and locations for filter options
  const availableCategories = useMemo(() => {
    return Array.from(new Set(retailers.map(r => r.retailerCategory).filter(Boolean)));
  }, [retailers]);
  const availableLocations = useMemo(() => {
    return Array.from(new Set(retailers.map(r => {
      // Extract city/area from address
      const addressParts = r.address?.split(',') || [];
      return addressParts[addressParts.length - 2]?.trim() || addressParts[addressParts.length - 1]?.trim();
    }).filter(Boolean)));
  }, [retailers]);

  // Beat filter state
  const [selectedBeatFilter, setSelectedBeatFilter] = useState<string>('all');

  // Reset beat filter when date changes
  useEffect(() => {
    setSelectedBeatFilter('all');
  }, [selectedDate]);

  // Show visits for selected date based on planned beats
  const allVisits = useMemo(() => {
    if (selectedBeatFilter === 'all') return retailers;
    return retailers.filter(r => r.beatId === selectedBeatFilter);
  }, [retailers, selectedBeatFilter]);

  const filteredVisits = useMemo(() => {
    // REMOVED: Don't return empty array when loading - show cached data while refreshing in background
    // if (dataLoading) return [];
    const normalizedSearch = searchTerm.toLowerCase();
    const filtered = allVisits.filter(visit => {
      const retailerName = String(visit.retailerName || '');
      const phone = String(visit.phone || '');
      const matchesSearch = retailerName.toLowerCase().includes(normalizedSearch) || phone.includes(searchTerm);
      let matchesStatus = true;
      if (statusFilter === 'planned') {
        // Show planned, in-progress, and cancelled visits
        matchesStatus = visit.status === 'planned' || visit.status === 'in-progress' || visit.status === 'cancelled';
      } else if (statusFilter === 'unproductive') {
        matchesStatus = visit.status === 'unproductive';
      } else if (statusFilter) {
        matchesStatus = visit.status === statusFilter;
      }

      // Apply advanced filters
      if (filters.category && visit.retailerCategory !== filters.category) {
        return false;
      }
      if (filters.priority && visit.priority !== filters.priority) {
        return false;
      }

      // Last visit filter
      if (filters.lastVisitDays) {
        const stats = retailerStats.get(visit.retailerId);
        if (filters.lastVisitDays === 'never') {
          if (stats?.daysSinceLastVisit !== null) return false;
        } else {
          const days = parseInt(filters.lastVisitDays);
          if (days === 90) {
            // 90+ days
            if (!stats?.daysSinceLastVisit || stats.daysSinceLastVisit < 90) return false;
          } else {
            if (!stats?.daysSinceLastVisit || stats.daysSinceLastVisit > days) return false;
          }
        }
      }

      // Average sales filter
      if (filters.avgSalesRange) {
        const stats = retailerStats.get(visit.retailerId);
        const avgSales = stats?.avgSales || 0;
        switch (filters.avgSalesRange) {
          case 'high':
            if (avgSales < 20000) return false;
            break;
          case 'medium':
            if (avgSales < 10000 || avgSales >= 20000) return false;
            break;
          case 'low':
            if (avgSales < 5000 || avgSales >= 10000) return false;
            break;
          case 'very-low':
            if (avgSales === 0 || avgSales >= 5000) return false;
            break;
          case 'zero':
            if (avgSales > 0) return false;
            break;
        }
      }

      // Location filter
      if (filters.location) {
        const addressParts = visit.address?.split(',') || [];
        const location = addressParts[addressParts.length - 2]?.trim() || addressParts[addressParts.length - 1]?.trim();
        if (location !== filters.location) return false;
      }
      return matchesSearch && matchesStatus;
    });

    // Apply sorting
    const routeSortActive = routeApplied && selectedDate === getLocalTodayDate();
    return filtered.sort((a, b) => {
      // Pending-sync (offline-created) retailers always float to the top
      const ap = (a as any).pendingSync ? 1 : 0;
      const bp = (b as any).pendingSync ? 1 : 0;
      if (ap !== bp) return bp - ap;
      // Suggested route applied: follow the Visit Optimiser stop order.
      // Retailers the run doesn't cover keep their place after the route.
      if (routeSortActive) {
        const as = stopByRetailer.get(String(a.retailerId || a.id))?.sequence ?? Infinity;
        const bs = stopByRetailer.get(String(b.retailerId || b.id))?.sequence ?? Infinity;
        if (as !== bs) return as - bs;
      }
      if (sortOrder === 'recent') {
        // Primary sort: use retailer createdAt from database (most reliable)
        const aCreated = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const bCreated = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        
        // If both have valid createdAt dates, sort by newest first
        if (aCreated > 0 || bCreated > 0) {
          // Retailers with createdAt come before those without
          if (aCreated > 0 && bCreated === 0) return -1;
          if (bCreated > 0 && aCreated === 0) return 1;
          // Both have createdAt - sort newest first
          if (aCreated !== bCreated) {
            return bCreated - aCreated;
          }
        }

        // Secondary: check sessionStorage for same-session additions
        try {
          const stored = sessionStorage.getItem('newlyAddedRetailerIds');
          if (stored) {
            const parsed = JSON.parse(stored);
            if (Array.isArray(parsed)) {
              const timestampMap = new Map<string, number>();
              parsed.forEach((item: { id: string; timestamp: number }) => {
                if (item.id && item.timestamp) {
                  timestampMap.set(item.id, item.timestamp);
                }
              });
              const aId = a.retailerId || a.id;
              const bId = b.retailerId || b.id;
              const aTimestamp = timestampMap.get(aId) || 0;
              const bTimestamp = timestampMap.get(bId) || 0;
              if (aTimestamp !== bTimestamp) {
                return bTimestamp - aTimestamp;
              }
            }
          }
        } catch (e) {
          console.error('Failed to parse newlyAddedRetailerIds:', e);
        }

        // Fall back to A-Z only if no date info available
        return String(a.retailerName || '').toLowerCase().localeCompare(String(b.retailerName || '').toLowerCase());
      }

      const nameA = String(a.retailerName || '').toLowerCase();
      const nameB = String(b.retailerName || '').toLowerCase();

      if (sortOrder === 'asc') {
        return nameA.localeCompare(nameB);
      } else {
        return nameB.localeCompare(nameA);
      }
    });
  }, [allVisits, searchTerm, statusFilter, filters, retailerStats, sortOrder, routeApplied, selectedDate, stopByRetailer]);
  const visitsForSelectedDate = retailers;

  // Use progressStats from the optimized hook for accurate counts
  // These are calculated directly from the database/cache with proper status logic
  // Activity visits (visit_type='activity') are not included in progressStats, so merge them here.
  const actProductive   = activityVisitCards.filter(a => a.status === 'productive').length;
  const actUnproductive = activityVisitCards.filter(a => a.status === 'unproductive').length;
  const actPending      = activityVisitCards.filter(a => !['productive','unproductive','cancelled'].includes(a.status ?? '')).length;
  const actTotal        = activityVisitCards.filter(a => a.status !== 'cancelled').length;

  const plannedVisitsCount = progressStats.planned + actPending; // Pending visits (renamed from planned)
  const productiveVisits   = progressStats.productive + actProductive;
  const unproductiveVisits = progressStats.unproductive + actUnproductive;
  const totalPlannedVisits = progressStats.totalPlanned + actTotal; // Total planned (doesn't change)
  const loadCollectTotal = useCallback(async () => {
    const who = activityViewUserId;
    if (!who || !selectedDate) { setCollectTotal(0); setCollectShops(0); return; }
    try {
      const { data, error } = await (supabase as any).rpc("get_collection_worklist", {
        p_date: selectedDate,
        p_user_id: who,
      });
      if (error) throw error;
      const list = (data as any[]) || [];
      setCollectTotal(list.reduce((s, r) => s + Number(r.pending_amount || 0), 0));
      setCollectShops(list.length);
    } catch (e) {
      // Non-fatal: the rest of the day's progress still works without this tile.
      console.error("[MyVisits] could not load the collection total", e);
      setCollectTotal(0);
      setCollectShops(0);
    }
  }, [selectedDate, activityViewUserId]);

  useEffect(() => { loadCollectTotal(); }, [loadCollectTotal]);

  const totalOrderValue = progressStats.totalOrderValue;
  // Teammate breakdown (shared beats). Only renders sub-labels when > 0.
  const teamProductive = (progressStats as any).teamProductive || 0;
  const teamUnproductive = (progressStats as any).teamUnproductive || 0;
  const teamOrderValue = (progressStats as any).teamOrderValue || 0;
  const mineProductive = Math.max(productiveVisits - teamProductive, 0);
  const mineUnproductive = Math.max(unproductiveVisits - teamUnproductive, 0);
  const mineOrderValue = Math.max(totalOrderValue - teamOrderValue, 0);
  const handleViewDetails = (visitId: string) => {
    window.location.href = `/visit/${visitId}`;
  };
  const handleStatusClick = (status: string) => {
    if (status === 'planned') {
      // Show both planned and in-progress when clicking planned beats
      setStatusFilter(statusFilter === 'planned' ? "" : 'planned');
    } else if (status === 'unproductive') {
      // Show unproductive visits
      setStatusFilter(statusFilter === 'unproductive' ? "" : 'unproductive');
    } else {
      setStatusFilter(statusFilter === status ? "" : status);
    }
  };
  const handleOrdersClick = async () => {
    if (!user || !selectedDate) return;
    try {
      // FIX: Use order_date instead of created_at for consistent date filtering
      const {
        data: orders,
        error
      } = await supabase.from('orders').select(`
          *,
          order_items (
            *
          )
        `).eq('user_id', user.id).eq('order_date', selectedDate);
      if (error) throw error;
      setOrdersData(orders || []);
      setIsOrdersDialogOpen(true);
    } catch (error) {
      console.error('Error loading orders:', error);
    }
  };

  return <Layout>
      <div className="p-2 sm:p-4 space-y-2 sm:space-y-4 mt-2 sm:mt-3">
        {/* Header Card */}
        <Card className="shadow-card bg-gradient-primary text-primary-foreground">
          <CardHeader className="pb-2 px-2 sm:px-6 pt-2 sm:pt-6">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <div>
                  <CardTitle className="text-base sm:text-xl font-bold leading-tight">{t('visits.title')}</CardTitle>
                  {optimizedBeatPlans.length <= 1 ? (
                    <p className="text-xs sm:text-base font-semibold mt-0.5 sm:mt-1 truncate leading-tight">{currentBeatName}</p>
                  ) : (
                    <div className="flex items-center gap-1.5 mt-1 overflow-x-auto no-scrollbar">
                      <button
                        onClick={() => setSelectedBeatFilter('all')}
                        className={cn(
                          "px-2 py-0.5 rounded-full text-[10px] sm:text-xs font-medium whitespace-nowrap transition-colors border",
                          selectedBeatFilter === 'all'
                            ? "bg-primary-foreground text-primary border-primary-foreground"
                            : "bg-primary-foreground/10 text-primary-foreground border-primary-foreground/30 hover:bg-primary-foreground/20"
                        )}
                      >
                        All
                      </button>
                      {optimizedBeatPlans.map(plan => (
                        <button
                          key={plan.beat_id}
                          onClick={() => setSelectedBeatFilter(plan.beat_id)}
                          className={cn(
                            "px-2 py-0.5 rounded-full text-[10px] sm:text-xs font-medium whitespace-nowrap transition-colors border",
                            selectedBeatFilter === plan.beat_id
                              ? "bg-primary-foreground text-primary border-primary-foreground"
                              : "bg-primary-foreground/10 text-primary-foreground border-primary-foreground/30 hover:bg-primary-foreground/20"
                          )}
                        >
                          {plan.beat_name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <ModuleHelpButton categoryId="my-visit" variant="onDark" />
              </div>
              <CompactMultiUserSelector
                selectedUserIds={selectedUserIds}
                onSelectionChange={(ids) => {
                  if (ids.length > 1) {
                    const newest = ids.filter(id => !selectedUserIds.includes(id));
                    setSelectedUserIds(newest.length > 0 ? [newest[0]] : [ids[ids.length - 1]]);
                  } else {
                    setSelectedUserIds(ids);
                  }
                }}
                variant="onDark"
                showAllTeam={false}
                enableOnBehalf
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-2 sm:space-y-4 px-2 sm:px-6 pb-2 sm:pb-6">
            {/* Calendar Selector */}
            <div className="flex items-center justify-between gap-1.5 sm:gap-2 mb-2 sm:mb-4">
               <div className="flex items-center gap-1.5 sm:gap-2 flex-1">
                 <Popover>
                   <PopoverTrigger asChild>
                      <Button variant="outline" className="bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20 text-[10px] sm:text-sm flex-1 sm:flex-none h-7 sm:h-9">
                        <CalendarIcon className="mr-1 h-3 w-3 sm:h-4 sm:w-4" />
                        <span className="truncate">
                          {t('visits.weekOf')} {format(selectedWeek, "MMM d, yyyy")}
                        </span>
                      </Button>
                   </PopoverTrigger>
                   <PopoverContent className="w-auto p-0" align="start">
                     <Calendar mode="single" selected={selectedWeek} onSelect={handleCalendarSelect} initialFocus className="pointer-events-auto" />
                   </PopoverContent>
                 </Popover>
               </div>
              <div className="flex items-center gap-1">
                <Button variant="outline" size="sm" onClick={() => navigateWeek('prev')} className="bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20 h-7 w-7 sm:h-8 sm:w-8 p-0 text-xs sm:text-sm">
                  ←
                </Button>
                <Button variant="outline" size="sm" onClick={() => navigateWeek('next')} className="bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20 h-7 w-7 sm:h-8 sm:w-8 p-0 text-xs sm:text-sm">
                  →
                </Button>
              </div>
            </div>
            
            <div className="grid grid-cols-7 gap-1 sm:gap-2">
              {weekDays.map(dayInfo => <button key={dayInfo.day} onClick={() => handleDayChange(dayInfo.day)} className={`relative p-1.5 sm:p-2 rounded-lg text-center transition-colors min-h-[50px] sm:min-h-[65px] ${selectedDay === dayInfo.day ? 'bg-primary-foreground text-primary' : dayInfo.isToday ? 'bg-primary-foreground/30 text-primary-foreground hover:bg-primary-foreground/40' : 'bg-primary-foreground/10 hover:bg-primary-foreground/20'}`}>
                  <div className="text-[9px] sm:text-xs font-medium leading-tight">{dayInfo.day}</div>
                  <div className="text-base sm:text-lg font-bold leading-tight mt-0.5">{dayInfo.date}</div>
                  {plannedDates.has(dayInfo.isoDate) && <div className="absolute top-0.5 right-0.5 w-1.5 h-1.5 sm:w-2.5 sm:h-2.5 rounded-full bg-success" />}
                </button>)}
            </div>

            {/* Quick Actions - Only show for own data, filtered by permissions */}
            {isViewingSelf && (() => {
              const allBeatEnabled = isBackdateAllowedForDate(selectedDate);
              const row1Buttons = [
                showAutoPlan && (
                  <Button key="auto-plan" variant="secondary" size="sm" className="bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20 text-[10px] sm:text-sm h-8 sm:h-9 px-1.5 sm:px-3" onClick={handleAutoGeneratePlan} disabled={isGeneratingPlan} title={t('visits.autoPlanHint')}>
                    {isGeneratingPlan ? <Loader2 size={12} className="mr-1 sm:mr-1.5 animate-spin" /> : <Sparkles size={12} className="mr-1 sm:mr-1.5" />}
                    <span className="whitespace-nowrap">{isGeneratingPlan ? t('visits.planning') : t('visits.autoPlan')}</span>
                  </Button>
                ),
                showAllBeat && (
                  <Button key="all-beat" variant="secondary" size="sm" className={`bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20 text-[10px] sm:text-sm h-8 sm:h-9 px-1.5 sm:px-3 ${!allBeatEnabled ? 'opacity-50 cursor-not-allowed' : ''}`} onClick={() => navigate(`/beat-planning?date=${selectedDate}`)} disabled={!allBeatEnabled}>
                    <Route size={12} className="mr-1 sm:mr-1.5" />
                    <span className="whitespace-nowrap">{t('visits.journeyPlan')}</span>
                  </Button>
                ),
                showRetailers && (
                  <Button key="retailers" variant="secondary" size="sm" className="bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20 text-[10px] sm:text-sm h-8 sm:h-9 px-1.5 sm:px-3" onClick={() => navigate('/my-retailers', { state: { returnTo: '/visits/retailers' } })}>
                    <Users size={12} className="mr-1 sm:mr-1.5" />
                    <span className="whitespace-nowrap">{t('visits.retailers')}</span>
                  </Button>
                ),
                showSummary && (
                  <Button key="summary" variant="secondary" size="sm" className="bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20 text-[9px] sm:text-sm h-8 sm:h-9 px-1 sm:px-3 overflow-hidden" onClick={() => navigate(`/today-summary?date=${selectedDate}`)}>
                    <FileText size={10} className="mr-0.5 sm:mr-1.5 flex-shrink-0" />
                    <span className="truncate">{t('visits.summary')}</span>
                  </Button>
                ),
              ].filter(Boolean);

              const row2Buttons = [
                showTimeline && (
                  <Button key="timeline" variant="secondary" size="sm" className="bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20 text-[9px] sm:text-sm h-8 sm:h-9 px-1 sm:px-3" onClick={() => { setTimelineDate(selectedDate ? new Date(selectedDate) : new Date()); setIsTimelineOpen(true); }}>
                    <Clock size={12} className="mr-0.5 sm:mr-1.5 flex-shrink-0" />
                    <span className="truncate">{t('visits.timeline')}</span>
                  </Button>
                ),
                showGpsTrack && (
                  <Button key="gps-track" variant="secondary" size="sm" className="bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20 text-[9px] sm:text-sm h-8 sm:h-9 px-1 sm:px-3" onClick={() => navigate('/gps-track')}>
                    <MapPin size={12} className="mr-0.5 sm:mr-1.5 flex-shrink-0" />
                    <span className="truncate">{t('visits.gpsTrack')}</span>
                  </Button>
                ),
                showVanStock && (
                  <Button key="van-stock" variant="secondary" size="sm" className="bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20 text-[9px] sm:text-sm h-8 sm:h-9 px-1 sm:px-3" onClick={() => setIsVanStockOpen(true)}>
                    <Truck size={12} className="mr-0.5 sm:mr-1.5 flex-shrink-0" />
                    <span className="truncate">{t('visits.vanStock')}</span>
                  </Button>
                ),
                showActivity && (
                  <Button key="activity" variant="secondary" size="sm" className="relative bg-primary-foreground/10 text-primary-foreground border-primary-foreground/20 hover:bg-primary-foreground/20 text-[9px] sm:text-sm h-8 sm:h-9 px-1 sm:px-3" onClick={() => setIsActivityModalOpen(true)}>
                    <Sparkles size={12} className="mr-0.5 sm:mr-1.5 flex-shrink-0" />
                    <span className="truncate">{t('visits.activity')}</span>
                    {overdueFollowUpCount > 0 && (
                      <Badge variant="destructive" className="absolute -top-1 -right-1 h-4 min-w-4 px-1 text-[9px] flex items-center justify-center rounded-full">
                        {overdueFollowUpCount}
                      </Badge>
                    )}
                  </Button>
                ),
              ].filter(Boolean);

              return (
                <>
                  {row1Buttons.length > 0 && (
                    <div className={`grid gap-1.5 sm:gap-2 mb-2`} style={{ gridTemplateColumns: `repeat(${Math.min(row1Buttons.length, 4)}, 1fr)` }}>
                      {row1Buttons}
                    </div>
                  )}
                  {row2Buttons.length > 0 && (
                    <div className={`grid gap-1.5 sm:gap-2 border-t border-primary-foreground/20 pt-2`} style={{ gridTemplateColumns: `repeat(${Math.min(row2Buttons.length, 4)}, 1fr)` }}>
                      {row2Buttons}
                    </div>
                  )}
                </>
              );
            })()}
          </CardContent>
        </Card>

        {/* AI Visit Optimizer — suggested route from the stored agent run.
            Stop ranks are day-specific, so only shown when viewing today. */}
        {isViewingSelf && selectedDate === getLocalTodayDate() && (
          <VisitOptimizerRouteCard
            stops={routeStops}
            totalKm={routeTotalKm}
            routeNote={routeNote}
            loading={routeLoading}
            applied={routeApplied}
            onSuggestRoute={() => {
              applyRouteOrder(true);
              toast.success("Route applied", {
                description: "Retailers are now arranged in the AI-suggested visiting order.",
              });
            }}
            onReset={() => applyRouteOrder(false)}
          />
        )}

        {/* Progress Card - filtered by permission */}
        {showTodaysProgress && <Card className="shadow-card bg-gradient-to-br from-primary/5 to-primary/10 border-primary/20">
          <CardContent className="p-2 sm:p-3">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between mb-2 gap-0.5 sm:gap-1">
              <h3 className="font-bold text-xs sm:text-base text-primary leading-tight">{t('visits.todaysProgress')}</h3>
              <div className="flex items-center gap-2">
                <div className="text-[9px] sm:text-xs text-muted-foreground leading-tight">
                  {(selectedDate ? new Date(selectedDate) : new Date()).toLocaleDateString('en-IN', {
                  weekday: 'long',
                  day: 'numeric',
                  month: 'short'
                })}
                </div>
                {/* Sync Data Button */}
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn(
                    "h-6 w-6 p-0 text-muted-foreground hover:text-primary",
                    !isOnline && "opacity-50 cursor-not-allowed"
                  )}
                  disabled={!isOnline}
                  onClick={() => {
                    if (!user?.id) return;
                    if (!navigator.onLine || networkStatus === 'offline') {
                      toast.error(t('visits.cannotSyncOffline'));
                      return;
                    }
                    setShowSyncModal(true);
                  }}
                  title={!isOnline ? "Cannot sync while offline" : "Sync all data for offline use"}
                >
                  <RefreshCw size={12} />
                </Button>
              </div>
            </div>
            
             {/* Stats Grid - Mobile Responsive - Reordered: Planned, Pending | Productive, Unproductive | Total Order Value, Points Earned */}
             <div className="grid grid-cols-2 gap-1.5 sm:gap-2">
               {/* Row 1: Planned, Pending */}
               <button className="bg-gradient-to-br from-indigo-50 to-indigo-100 hover:from-indigo-100 hover:to-indigo-150 border border-indigo-200 p-2 sm:p-3 rounded-lg text-center transition-all flex flex-col items-center justify-center min-h-[70px] sm:min-h-[85px]">
                 <div className="text-base sm:text-xl font-bold text-indigo-600 leading-tight">{totalPlannedVisits}</div>
                 <div className="text-[9px] sm:text-xs font-medium text-indigo-600/80 mt-1 leading-tight">{t('visits.plannedVisits')}</div>
               </button>
               <button onClick={() => handleStatusClick("planned")} className={`p-2 sm:p-3 rounded-lg text-center transition-all transform hover:scale-105 flex flex-col items-center justify-center min-h-[70px] sm:min-h-[85px] ${statusFilter === "planned" ? "bg-primary text-primary-foreground shadow-lg shadow-primary/25" : "bg-gradient-to-br from-blue-50 to-blue-100 hover:from-blue-100 hover:to-blue-150 border border-blue-200"}`}>
                 <div className="text-base sm:text-xl font-bold leading-tight">{plannedVisitsCount}</div>
                 <div className="text-[9px] sm:text-xs font-medium opacity-80 mt-1 leading-tight">{t('visits.pendingVisits')}</div>
               </button>
               
               {/* Row 2: Productive, Unproductive */}
               <button onClick={() => handleStatusClick("productive")} className={`p-2 sm:p-3 rounded-lg text-center transition-all transform hover:scale-105 flex flex-col items-center justify-center min-h-[70px] sm:min-h-[85px] ${statusFilter === "productive" ? "bg-success text-success-foreground shadow-lg shadow-success/25" : "bg-gradient-to-br from-success/10 to-success/20 hover:from-success/20 hover:to-success/30 border border-success/30 text-success"}`}>
                 <div className="text-base sm:text-xl font-bold leading-tight">{productiveVisits}</div>
                 <div className="text-[9px] sm:text-xs font-medium opacity-80 mt-1 leading-tight">{t('visits.productive')}</div>
                 {teamProductive > 0 && (
                   <div className="text-[9px] sm:text-[10px] font-medium mt-0.5 leading-tight opacity-90">
                     {mineProductive} mine · {teamProductive} team
                   </div>
                 )}
               </button>
               <button onClick={() => handleStatusClick("unproductive")} className={`p-2 sm:p-3 rounded-lg text-center transition-all transform hover:scale-105 flex flex-col items-center justify-center min-h-[70px] sm:min-h-[85px] ${statusFilter === "unproductive" ? "bg-destructive text-destructive-foreground shadow-lg shadow-destructive/25" : "bg-gradient-to-br from-destructive/10 to-destructive/20 hover:from-destructive/20 hover:to-destructive/30 border border-destructive/30 text-destructive"}`}>
                 <div className="text-base sm:text-xl font-bold leading-tight">{unproductiveVisits}</div>
                  <div className="text-[9px] sm:text-xs font-medium opacity-80 mt-1 leading-tight">{t('visits.unproductive')}</div>
                  {teamUnproductive > 0 && (
                    <div className="text-[9px] sm:text-[10px] font-medium mt-0.5 leading-tight opacity-90">
                      {mineUnproductive} mine · {teamUnproductive} team
                    </div>
                  )}
                </button>
                
                {/* Row 3: Total Order Value, Points Earned */}
               <button onClick={() => navigate(`/today-summary?date=${selectedDate}`)} className="bg-gradient-to-r from-success/10 to-success/5 p-2 sm:p-3 rounded-lg border border-success/20 cursor-pointer hover:from-success/15 hover:to-success/10 transition-all flex flex-col items-center justify-center text-center min-h-[70px] sm:min-h-[85px]">
                 <div className="text-base sm:text-xl font-bold text-success leading-tight">{formatMoney(Math.round(totalOrderValue))}</div>
                 <div className="text-[9px] sm:text-xs text-success/80 font-medium mt-1 leading-tight">{t('visits.totalOrderValue')}</div>
                 {teamOrderValue > 0 && (
                   <div className="text-[9px] sm:text-[10px] font-medium text-success/70 mt-0.5 leading-tight">
                     {formatMoney(Math.round(mineOrderValue))} mine · {formatMoney(Math.round(teamOrderValue))} team
                   </div>
                 )}
               </button>
               <button onClick={() => setIsPointsDialogOpen(true)} className="bg-gradient-to-r from-amber-500/10 to-yellow-500/10 p-2 sm:p-3 rounded-lg border border-amber-500/20 cursor-pointer hover:from-amber-500/15 hover:to-yellow-500/15 transition-all flex flex-col items-center justify-center text-center min-h-[70px] sm:min-h-[85px]">
                 <div className="text-base sm:text-xl font-bold text-amber-600 leading-tight">{pointsEarnedToday}</div>
                 <div className="text-[9px] sm:text-xs text-amber-600/80 font-medium mt-1 leading-tight">{t('visits.pointsEarned')}</div>
               </button>

               {/* Row 4: what this round owes. Full width because it is the one
                   tile a rep acts on rather than reads - it opens the shops
                   planned for this day that still owe money. */}
               <button
                 onClick={() => setCollectOpen(true)}
                 disabled={collectShops === 0}
                 className="col-span-2 flex min-h-[70px] flex-col items-center justify-center rounded-lg border border-destructive/20 bg-gradient-to-r from-destructive/10 to-destructive/5 p-2 text-center transition-all hover:from-destructive/15 hover:to-destructive/10 disabled:cursor-default disabled:opacity-60 disabled:hover:from-destructive/10 sm:min-h-[85px] sm:p-3"
               >
                 <div className="text-base font-bold leading-tight text-destructive sm:text-xl">{formatMoney(Math.round(collectTotal))}</div>
                 <div className="mt-1 text-[9px] font-medium leading-tight text-destructive/80 sm:text-xs">
                   To Collect Today
                 </div>
                 <div className="mt-0.5 text-[9px] leading-tight text-destructive/70 sm:text-[10px]">
                   {collectShops === 0
                     ? "nothing outstanding on this round"
                     : `${collectShops} shop${collectShops === 1 ? "" : "s"} on this round · tap to collect`}
                 </div>
               </button>
             </div>
           </CardContent>
        </Card>}

        <CollectTodayDrawer
          open={collectOpen}
          onOpenChange={setCollectOpen}
          date={selectedDate}
          userId={activityViewUserId}
          onCollected={loadCollectTotal}
        />

        {/* Insights Panel - Target vs Actual & Priority Retailers */}
        {showInsightsTarget && <InsightsPanel
          userId={user?.id}
          recommendations={retailerPriorityRecs}
          onGenerateRecommendations={() => currentBeatId && generateRetailerRecs('retailer_priority', currentBeatId)}
          onFeedback={provideRetailerFeedback}
          recommendationsLoading={retailerRecsLoading}
          beatId={currentBeatId}
          hasBeat={plannedBeats.length > 0 && !!currentBeatId}
        />}

        {/* Enhanced Search and Filter Bar - Mobile Optimized */}
        <Card className="shadow-card bg-gradient-to-r from-primary/5 to-primary/10 border-primary/20">
          <CardContent className="p-2">
            <div className="flex gap-2 items-center">
              <div className="flex-1 min-w-0">
                <SearchInput placeholder={t('visits.searchPlaceholder')} value={searchTerm} onChange={setSearchTerm} />
              </div>
              <VoiceSearchButton onSearchResult={(text) => setSearchTerm(text)} />
              <VisitFilters filters={filters} onFiltersChange={setFilters} availableCategories={availableCategories} availableLocations={availableLocations} />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="bg-gradient-to-r from-primary/10 to-primary/5 border-primary/20 hover:from-primary/15 hover:to-primary/10 h-9 w-9 p-0 flex-shrink-0"
                    title={t('visits.sortAlphabetically')}
                  >
                    <ArrowUpDown className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="bg-background z-50">
                  <DropdownMenuItem onClick={() => setSortOrder('recent')} className={cn("cursor-pointer", sortOrder === 'recent' && "bg-primary/10")}>
                    {t('visits.recent')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setSortOrder('asc')} className={cn("cursor-pointer", sortOrder === 'asc' && "bg-primary/10")}>
                    A-Z
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setSortOrder('desc')} className={cn("cursor-pointer", sortOrder === 'desc' && "bg-primary/10")}>
                    Z-A
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </CardContent>
        </Card>

        {/* Start Beat Button - Only for Prajwal when retailers exist */}
        {userProfile?.full_name === 'Prajwal' && filteredVisits.length > 0 && (
          <StartBeatButton 
            retailers={filteredVisits}
            className="w-full bg-gradient-to-r from-primary to-primary/80 text-primary-foreground hover:from-primary/90 hover:to-primary/70 h-10 sm:h-11 text-sm sm:text-base font-medium shadow-lg"
          />
        )}

        {/* Visits List */}
        <div className="space-y-2 sm:space-y-3">
          {/* Loading state - show while data is being fetched on slow networks */}
          {dataLoading && !hasLoadedOnce && filteredVisits.length === 0 && (
            <Card className="shadow-card">
              <CardContent className="p-4 sm:p-8 text-center">
                <div className="animate-pulse">
                  <div className="h-8 w-8 mx-auto mb-3 bg-muted rounded-full" />
                  <div className="h-4 w-32 mx-auto mb-2 bg-muted rounded" />
                  <div className="h-3 w-48 mx-auto bg-muted rounded" />
                </div>
                <p className="text-xs text-muted-foreground mt-3">{t('visits.loadingVisits')}</p>
              </CardContent>
            </Card>
          )}
          
          {/* Show beat plans with 0 retailers - ONLY after loading completes */}
          {!dataLoading && hasLoadedOnce && plannedBeats.length > 0 && filteredVisits.length === 0 && searchTerm === '' && (
            <Card className="shadow-card border-primary/20">
              <CardContent className="p-4 text-center">
                <Users size={32} className="mx-auto text-muted-foreground mb-3" />
                <h3 className="font-semibold text-muted-foreground mb-2">
                  {plannedBeats.map(bp => bp.beat_name).join(', ')}
                </h3>
                <p className="text-sm text-muted-foreground mb-3">
                  This beat has 0 retailers assigned
                </p>
                <Button 
                  variant="outline" 
                  size="sm"
                  onClick={() => navigate('/my-beats')}
                >
                  Add Retailers to Beat
                </Button>
              </CardContent>
            </Card>
          )}
          
          <ActivityVisitDetail
            open={!!detailActivity}
            onOpenChange={(o) => { if (!o) setDetailActivity(null); }}
            activity={detailActivity}
            onChanged={() => {
              refreshActivityVisits();
              window.dispatchEvent(new CustomEvent('visitDataChanged'));
            }}
          />

          {/* Activity Events Table - shown above visit list, ONLY after parent data loads to prevent flicker */}
          {hasLoadedOnce && (isViewingSelf ? user?.id : selectedUserIds[0]) && (
            <ActivityEventsTable
              canEditEvent={can('action_activity_edit', 'edit')}
              userId={isViewingSelf ? user!.id : selectedUserIds[0]}
              selectedDate={selectedDate}
              onActivitiesLoaded={(count) => setHasActivities(count > 0)}
              onActivityChanged={() => {
                refreshActivityVisits();
                window.dispatchEvent(new CustomEvent('visitDataChanged'));
              }}
              onOpenDetail={(row, visitStatus) => setDetailActivity({
                visitId: row.visit_id!,
                activityEventId: row.id,
                activityName: row.activity_name || 'Activity',
                activityType: row.activity_type ?? null,
                status: visitStatus?.status ?? (row as any).status ?? null,
                checkInTime: visitStatus?.check_in_time ?? (row as any).check_in_time ?? null,
                checkOutTime: visitStatus?.check_out_time ?? (row as any).check_out_time ?? null,
                durationMinutes: row.duration_minutes ?? null,
                remarks: row.remarks ?? null,
                plannedDate: row.activity_date,
              })}
            />
          )}

          {/* Distributor visits — their own section, because this page's card
              list is built around retailers, beats and beat points. */}
          {hasLoadedOnce && (isViewingSelf ? user?.id : selectedUserIds[0]) && (
            <DistributorVisitsTable
              userId={isViewingSelf ? user?.id : selectedUserIds[0]}
              selectedDate={selectedDate}
              readOnly={!isViewingSelf}
              onChanged={() => window.dispatchEvent(new CustomEvent('visitDataChanged'))}
            />
          )}

          {/* Carry-forward banner — visible only for self + today */}
          {isViewingSelf && user?.id && selectedDate === getLocalTodayDate() && (
            <CarryForwardBanner userId={user.id} date={selectedDate} variant="banner" />
          )}

          {/* Missed beat days — moved to Plan My Journey (/visits) */}



          {/* No visits message - ONLY after loading completes AND a brief settling period */}
          {!dataLoading && hasLoadedOnce && filteredVisits.length === 0 && !hasActivities && (plannedBeats.length === 0 || searchTerm !== '') ? <Card className="shadow-card">
              <CardContent className="p-4 sm:p-8 text-center">
                <CalendarIcon size={32} className="sm:w-12 sm:h-12 mx-auto text-muted-foreground mb-3 sm:mb-4" />
                <h3 className="font-semibold text-muted-foreground mb-2 text-sm sm:text-base">{t('visits.noVisitsFound')}</h3>
                <p className="text-xs sm:text-sm text-muted-foreground mb-3 sm:mb-4">
                  {t('visits.adjustSearch')}
                </p>
                <Button className="mt-2 sm:mt-4 text-xs sm:text-sm h-8 sm:h-auto" onClick={() => setIsCreateVisitModalOpen(true)}>
                  <Plus size={14} className="mr-1 sm:mr-2" />
                  {t('visits.createNewVisit')}
                </Button>
              </CardContent>
            </Card> : filteredVisits.length > 0 && <VirtualizedVisitList visits={filteredVisits} onViewDetails={handleViewDetails} selectedDate={selectedDate} viewingUserId={isViewingSelf ? undefined : selectedUserIds[0]} pointsByRetailer={pointsData?.byRetailer as any} />}
        </div>

        {/* Create New Visit Modal */}
        <CreateNewVisitModal isOpen={isCreateVisitModalOpen} onClose={() => setIsCreateVisitModalOpen(false)} initialDate={selectedDate} onVisitCreated={() => {
        // Trigger data refresh
        window.dispatchEvent(new Event('visitDataChanged'));
      }} />

        {/* Request backdate approval */}
        <AlertDialog open={!!backdateApprovalPrompt} onOpenChange={(o) => { if (!o) setBackdateApprovalPrompt(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Request approval to backdate to {backdateApprovalPrompt?.isoDate}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t('visits.backdateRequestDesc')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {backdateCfg.requireReason && (
              <div className="py-2">
                <label className="text-sm font-medium">{t('visits.reason')}</label>
                <textarea
                  className="mt-1 w-full min-h-[80px] rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={backdateApprovalReason}
                  onChange={(e) => setBackdateApprovalReason(e.target.value)}
                  placeholder={t('visits.backdateReasonPlaceholder')}
                />
              </div>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={backdateApprovalSubmitting}>{t('common.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => { e.preventDefault(); submitBackdateApprovalRequest(); }}
                disabled={backdateApprovalSubmitting}
              >
                {backdateApprovalSubmitting ? 'Sending…' : 'Send request'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>


        {/* Orders Dialog */}
        <Dialog open={isOrdersDialogOpen} onOpenChange={setIsOrdersDialogOpen}>
          <DialogContent className="max-w-[95vw] sm:max-w-4xl max-h-[85vh] sm:max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-sm sm:text-base">
                <FileText className="h-4 w-4 sm:h-5 sm:w-5" />
                {t('visits.ordersPlacedToday')}
              </DialogTitle>
            </DialogHeader>
            
            <div className="mt-3 sm:mt-4">
              {ordersData.length === 0 ? <div className="text-center py-6 sm:py-8">
                  <p className="text-muted-foreground text-sm sm:text-base">{t('visits.noOrdersToday')}</p>
                </div> : <div className="space-y-3 sm:space-y-4">
                  {ordersData.map((order, index) => <Card key={order.id} className="border border-border/40">
                      <CardHeader className="pb-2 sm:pb-3">
                        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
                          <div>
                            <h4 className="font-semibold text-sm sm:text-base">{t('visits.orderNumber')}{index + 1}</h4>
                            <p className="text-xs sm:text-sm text-muted-foreground">
                              {order.retailer_name} • {format(new Date(order.created_at), 'hh:mm a')}
                            </p>
                          </div>
                          <Badge variant="secondary" className="bg-success/10 text-success text-xs sm:text-sm">
                            {formatMoney(Number(order.total_amount))}
                          </Badge>
                        </div>
                      </CardHeader>
                      <CardContent className="px-3 sm:px-6">
                        {order.order_items && order.order_items.length > 0 && <div className="space-y-2">
                            <p className="text-xs sm:text-sm font-medium text-muted-foreground">{t('visits.items')}</p>
                            <div className="w-full">
                              <Table className="w-full table-fixed">
                                <TableHeader>
                                  <TableRow>
                                    <TableHead className="text-xs sm:text-sm w-[35%]">{t('visits.product')}</TableHead>
                                    <TableHead className="text-xs sm:text-sm w-[22%]">{t('visits.quantity')}</TableHead>
                                    <TableHead className="text-xs sm:text-sm w-[20%]">{t('visits.rate')}</TableHead>
                                    <TableHead className="text-xs sm:text-sm w-[23%] text-right">{t('visits.total')}</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {order.order_items.map((item: any) => <TableRow key={item.id}>
                                      <TableCell className="text-xs sm:text-sm break-words">{item.product_name}</TableCell>
                                      <TableCell className="text-xs sm:text-sm">{item.quantity} {item.unit}</TableCell>
                                      <TableCell className="text-xs sm:text-sm">{formatMoney(Number(item.rate))}</TableCell>
                                      <TableCell className="text-xs sm:text-sm text-right">{formatMoney(Number(item.total))}</TableCell>
                                    </TableRow>)}
                                </TableBody>
                              </Table>
                            </div>
                          </div>}
                      </CardContent>
                    </Card>)}
                </div>}
            </div>
          </DialogContent>
        </Dialog>

        {/* Points Details Modal - Task-wise breakdown */}
        <PointsDetailsModal 
          open={isPointsDialogOpen} 
          onOpenChange={(open) => {
            setIsPointsDialogOpen(open);
            // Refresh points data when modal closes to sync dashboard
            if (!open) {
              invalidateData?.();
            }
          }} 
          userId={user?.id || ''} 
          timeFilter="today"
        />

        {/* Timeline View Dialog */}
        <Dialog open={isTimelineOpen} onOpenChange={setIsTimelineOpen}>
          <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{t('visits.timelineView')} - {format(timelineDate, 'MMM dd, yyyy')}</DialogTitle>
            </DialogHeader>
            <TimelineView visits={timelineVisits} dayStart={timelineDayStart} selectedDate={timelineDate} onDateChange={date => {
            setTimelineDate(date);
            if (timelineTargetUserId) {
              loadTimelineVisits(date, timelineTargetUserId);
            }
          }} />
          </DialogContent>
        </Dialog>

        {/* Van Stock Management Dialog */}
        <VanStockManagement open={isVanStockOpen} onOpenChange={setIsVanStockOpen} selectedDate={selectedDate} />

        {/* Activity Modal */}
        <AddActivityModal open={isActivityModalOpen} onOpenChange={setIsActivityModalOpen} />


        {/* Clear Cache Confirmation Dialog */}
        <AlertDialog open={showClearCacheDialog} onOpenChange={setShowClearCacheDialog}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('visits.clearCacheTitle')}</AlertDialogTitle>
              <AlertDialogDescription>
                {t('visits.clearCacheDesc')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={async () => {
                  if (!user?.id) return;
                  try {
                    await offlineStorage.clear(STORES.VISITS);
                    await offlineStorage.clear(STORES.ORDERS);
                    await offlineStorage.clear(STORES.BEAT_PLANS);
                    
                    const snapshotKey = `myvisits_snapshot_${user.id}_${selectedDate}`;
                    await Preferences.remove({ key: snapshotKey });
                    await Preferences.remove({ key: 'visit_status_cache' });
                    
                    toast.success(t('visits.cacheCleared'));
                    invalidateData?.();
                    // Dispatch global refresh event instead of full page reload
                    window.dispatchEvent(new CustomEvent('globalDataRefresh', { detail: { source: 'cacheClear' } }));
                  } catch (err) {
                    console.error('Cache clear error:', err);
                    toast.error(t('visits.cacheClearFailed'));
                  }
                }}
              >
                {t('visits.clearCache')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Sync Data Modal */}
        <SyncDataModal 
          isOpen={showSyncModal} 
          onClose={() => setShowSyncModal(false)}
          onComplete={() => {
            invalidateData?.();
            toast.success(t('visits.syncSuccess'));
          }}
        />
      </div>
    </Layout>;
};