import { Suspense, lazy, useEffect, useRef } from "react";
import { I18nextProvider } from 'react-i18next';
import i18n from '@/i18n/config';
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TallyConnectionPopup } from "@/components/notifications/TallyConnectionPopup";
import { PricingPage } from "@/pages/website/PricingPage";
import { HelmetProvider } from "react-helmet-async";
import { RouteSEO } from "@/components/SEO/RouteSEO";
import { ScrollToTop } from "./components/ScrollToTop";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { BrowserRouter, Routes, Route, Navigate, useNavigate, useLocation } from "react-router-dom";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { isQAMode } from "@/lib/tableRouter";
import { registerNavigator as registerQANavigator } from "@/qa/automation/navigate";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { FeatureProvider } from "@/context/FeatureContext";
import { CurrencyProvider } from "@/contexts/CurrencyContext";

import { ProtectedRoute } from "@/components/auth/ProtectedRoute";
import { RoleBasedAuthPage } from "@/components/auth/RoleBasedAuthPage";
import { useMasterDataCache } from "@/hooks/useMasterDataCache";
import { cacheWarmingStore } from "@/components/CacheWarmingProgress";
import { offlineStorage, STORES } from "@/lib/offlineStorage";
import { LoadingScreen } from "@/components/LoadingScreen";
import { useAndroidBackButton } from "@/hooks/useAndroidBackButton";
import { visitStatusCache } from "@/lib/visitStatusCache";
import { NetworkProvider, useNetwork } from "@/contexts/NetworkContext";
import { QAModeProvider } from "@/contexts/QAModeContext";
import { SlowConnectionBanner } from "@/components/SlowConnectionBanner";
// PWA install prompt removed per user request
import ForcedPasswordChangeDialog from "@/components/auth/ForcedPasswordChangeDialog";
import { useActivityTracker } from "@/hooks/useActivityTracker";
import { useModuleUsageTracker } from "@/hooks/useModuleUsageTracker";
import { Capacitor } from '@capacitor/core';
import { initWebPush } from '@/lib/firebaseMessaging';
import { isSuperAdminPage } from '@/lib/readOnlySession/viewing';

// Initialize visit status cache early to avoid flicker
visitStatusCache.init();

// All pages imported directly for instant loading in APK (no lazy loading)
import { LandingPage } from "./pages/LandingPage";
import FeatureListPage from "./pages/website/FeatureListPage";
import TechnologyPage from "./pages/website/TechnologyPage";
import FieldSalesSolution from "./pages/website/solutions/FieldSalesSolution";
import DistributorPortalSolution from "./pages/website/solutions/DistributorPortalSolution";

import VanSalesSolution from "./pages/website/solutions/VanSalesSolution";
import { ProfessionalServicesSolution } from "./pages/website/solutions/ProfessionalServicesSolution";
import ROICalculator from "./pages/website/ROICalculator";
import InsightsPage from "./pages/website/InsightsPage";
import MigrationPlanPage from "./pages/website/MigrationPlanPage";
import MigrationChecklistPage from "./pages/website/MigrationChecklistPage";
import ImplementationToolkitPage from "./pages/website/ImplementationToolkitPage";
import { ProfessionalServicesROIBlog } from "./pages/website/blogs/ProfessionalServicesROIBlog";
import { ProfessionalServicesChecklistBlog } from "./pages/website/blogs/ProfessionalServicesChecklistBlog";
import { ContactPage } from "./pages/website/ContactPage";
import PrivacyPolicyPage from "./pages/website/PrivacyPolicyPage";
import DemoRequestPage from "./pages/website/DemoRequestPage";
// Website pages carried over from preprod (production website — do not remove)
import RetailerPortalSolution from "./pages/website/solutions/RetailerPortalSolution";
import QuickLocateSolution from "./pages/website/solutions/QuickLocateSolution";
import ROITrackerPage from "./pages/website/ROITrackerPage";
import ConnectorsPage from "./pages/website/ConnectorsPage";
import ImpactPage from "./pages/website/ImpactPage";
import { WhyQuickappBlog } from "./pages/website/blogs/WhyQuickappBlog";
import { BharathBeveragesCaseStudy } from "./pages/website/blogs/BharathBeveragesCaseStudy";
import ChoosingDMSGuideBlog from "./pages/website/blogs/ChoosingDMSGuideBlog";
import Index from "./pages/Index";
import Copilot from "./modules/copilot/pages/CopilotPage";
import { AiModuleShell } from "./modules/quickapp-ai/components/AiModuleShell";
import { RoutePermissionGuard } from "./components/auth/RoutePermissionGuard";
import AiChatPage from "./modules/quickapp-ai/pages/AiChatPage";
import AiWorkflowsPage from "./modules/quickapp-ai/pages/AiWorkflowsPage";
import AiInsightsPage from "./modules/quickapp-ai/pages/AiInsightsPage";
import SahayaPage from "./modules/quickapp-ai/pages/SahayaPage";
import NotificationDetail from "./pages/NotificationDetail";
import NotificationHistory from "./pages/NotificationHistory";
import { MyVisits } from "./pages/MyVisits";
import { OrderEntry } from "./pages/OrderEntry";
import CounterSales from "./pages/CounterSales";
import EventCreate from "./pages/EventCreate";
import EventOrders from "./pages/EventOrders";
import EventStockTracker from "./pages/EventStockTracker";
import EventSummary from "./pages/EventSummary";
import { Cart } from "./pages/Cart";
import { MyRetailers } from "./pages/MyRetailers";
import { MyBeats } from "./pages/MyBeats";
import MassBeatTransfer from "./pages/MassBeatTransfer";
import BeatDesigner from "./pages/BeatDesigner";
import { AddRetailer } from "./pages/AddRetailer";
import Attendance from "./pages/Attendance";
import { TodaySummary } from "./pages/TodaySummary";
import UomQuantityReportPage from "./pages/UomQuantityReportPage";
import { BeatPlanningFeature } from "./pages/features/BeatPlanningFeature";
import { RetailerManagementFeature } from "./pages/features/RetailerManagementFeature";
import { VisitSchedulingFeature } from "./pages/features/VisitSchedulingFeature";
import { SalesAnalyticsFeature } from "./pages/features/SalesAnalyticsFeature";
import { PerformanceTrackingFeature } from "./pages/features/PerformanceTrackingFeature";
import { GrowthAnalyticsFeature } from "./pages/features/GrowthAnalyticsFeature";
import { VisitPlanner } from "./pages/VisitPlanner";
import { BeatPlanning } from "./pages/BeatPlanning";
import { VisitDetail } from "./pages/VisitDetail";
import { CreateBeat } from "./pages/CreateBeat";
import { BeatAnalytics } from "./pages/BeatAnalytics";
import { AddBeat } from "./pages/AddBeat";
import AddRecords from "./pages/AddRecords";
import Leaderboard from "./pages/Leaderboard";
import Performance from "./pages/Performance";

import CompetencyDashboard from "./pages/CompetencyDashboard";
import TeamCompetency from "./pages/TeamCompetency";
import CompetencyAdmin from "./pages/CompetencyAdmin";
import CompetencyDetail from "./pages/CompetencyDetail";
import Analytics from "./pages/Analytics";
import { Schemes } from "./pages/Schemes";
import { AdminDashboard } from "./pages/AdminDashboard";
import AdminControls from "./pages/AdminControls";
import FeatureManagement from "./pages/FeatureManagement";
import ProductManagementPage from "./pages/ProductManagementPage";
import UomMasterPage from "./pages/UomMasterPage";
import BeatCoordinator from "./pages/admin/BeatCoordinator";
import MyOperations from "./pages/MyOperations";
import SchemeMasterPage from "./pages/SchemeMasterPage";
import SchemeAnalytics from "./pages/SchemeAnalytics";
import AttendanceManagement from "./pages/AttendanceManagement";
import ActivitiesInfo from "./pages/ActivitiesInfo";
import BadgesInfo from "./pages/BadgesInfo";
import FeedbackManagement from "./pages/FeedbackManagement";
import CompetitionMaster from "./pages/CompetitionMaster";
import CompetitorDetail from "./pages/CompetitorDetail";
import NotFound from "./pages/NotFound";
import { isQAMode as isQAModeEnv } from "./lib/tableRouter";

// QA-only screens: lazy-loaded so they never land in the production bundle.
const RunTestsScreen = lazy(() => import("./qa/screens/RunTestsScreen"));
const AutomatedTestsScreen = lazy(() => import("./qa/screens/AutomatedTestsScreen"));
const CustomTestScreen = lazy(() => import("./qa/screens/CustomTestScreen"));
const TestResultsScreen = lazy(() => import("./qa/screens/TestResultsScreen"));

// Customer Portal Pages
import CustomerLogin from "./pages/customer-portal/CustomerLogin";
import CustomerLayout from "./pages/customer-portal/CustomerLayout";
import CustomerHome from "./pages/customer-portal/CustomerHome";
import CustomerCatalog from "./pages/customer-portal/CustomerCatalog";
import CustomerCart from "./pages/customer-portal/CustomerCart";
import CustomerOrders from "./pages/customer-portal/CustomerOrders";
import CustomerOrderDetail from "./pages/customer-portal/CustomerOrderDetail";
import CustomerOrderSuccess from "./pages/customer-portal/CustomerOrderSuccess";
import CustomerChat from "./pages/customer-portal/CustomerChat";
import CustomerSchemes from "./pages/customer-portal/CustomerSchemes";
import CustomerReports from "./pages/customer-portal/CustomerReports";
import CustomerPrices from "./pages/customer-portal/CustomerPrices";
import CustomerNotifications from "./pages/customer-portal/CustomerNotifications";
import EmployeeDirectoryPage from "./pages/employees/EmployeeDirectoryPage";
import InfluencersPage from "./pages/influencers/InfluencersPage";
import InfluencerDetailPage from "./pages/influencers/InfluencerDetailPage";
import CommunicationCenter from "./pages/CommunicationCenter";
import InfluencerPortalLogin from "./pages/influencer-portal/InfluencerPortalLogin";
import InfluencerPortalHome from "./pages/influencer-portal/InfluencerPortalHome";
import EmployeePortalLogin from "./pages/employee-portal/EmployeePortalLogin";
import EmployeePortalHome from "./pages/employee-portal/EmployeePortalHome";
import UserRoles from "./pages/UserRoles";
import BrandingRequests from "./pages/BrandingRequests";
import { BeatDetail } from "./pages/BeatDetail";
import EmployeeOnboarding from "./pages/EmployeeOnboarding";
import Employee360 from "./pages/Employee360";
import Vendors from "./pages/Vendors";
import { RetailerDetail } from "./pages/RetailerDetail";
import TerritoriesAndDistributors from "./pages/TerritoriesAndDistributors";
import TerritoryDetail from "./pages/TerritoryDetail";
import Operations from "./pages/Operations";
import EditedOrders from "./pages/EditedOrders";
import GPSTrack from "./pages/GPSTrack";
import GPSTrackManagement from "./pages/GPSTrackManagement";
import RetailManagement from "./pages/RetailManagement";
import VanSalesManagement from "./pages/VanSalesManagement";
import AdminExpenseManagement from "./pages/AdminExpenseManagement";
import MyExpenses from "./pages/MyExpenses";
import ExpenseApprovals from "./pages/ExpenseApprovals";
import UserProfile from "./pages/UserProfile";
import CompleteProfile from "./pages/CompleteProfile";
import GamificationAdmin from "./pages/GamificationAdmin";
import InvoiceManagement from "./pages/InvoiceManagement";
import CreditNoteCreate from "./pages/CreditNoteCreate";
import CompanyProfile from "./pages/CompanyProfile";
import GamePolicy from "./pages/GamePolicy";
import GameDetails from "./pages/GameDetails";
import CreditManagement from "./pages/CreditManagement";
import RetailerLoyaltyAdmin from "./pages/RetailerLoyaltyAdmin";
import RetailerLoyalty from "./pages/RetailerLoyalty";
import SecurityManagement from "./pages/SecurityManagement";

import PerformanceModuleAdmin from "./pages/admin/PerformanceModuleAdmin";
import PriceBookAdmin from "./pages/admin/PriceBookAdmin";
import PriceBookDetail from "./pages/admin/PriceBookDetail";
import PriceSimulator from "./pages/admin/PriceSimulator";
import RecycleBin from "./pages/RecycleBin";
import RecycleBinAdmin from "./pages/admin/RecycleBinAdmin";
import DistributorPortalAdmin from "./pages/admin/DistributorPortalAdmin";
import TargetVsActual from "./pages/admin/TargetVsActual";
import PincodeMasterPage from "./pages/admin/PincodeMasterPage";
import ZohoBooksSync from "./pages/ZohoBooksSync";
import PincodeDetailPage from "./pages/admin/PincodeDetailPage";
import HierarchyTargets from "./pages/admin/HierarchyTargets";
import TaxMaster from "./pages/admin/TaxMaster";
import RetailerExternalDBPage from "./pages/admin/RetailerExternalDBPage";
import RetailerUnsortedPage from "./pages/admin/RetailerUnsortedPage";
import NotificationRulesAdmin from "./pages/admin/NotificationRulesAdmin";
import ActivityTypeManagement from "./components/admin/ActivityTypeManagement";
import SyncHealth from "./pages/admin/SyncHealth";
import TallyConnector from "./pages/admin/TallyConnector";
import ZohoPaymentsSandbox from "./pages/admin/ZohoPaymentsSandbox";
import DbHealth from "./pages/admin/DbHealth";
import ActivityCoordinator from "./pages/ActivityCoordinator";
import MyTargets from "./pages/MyTargets";
import MyTarget from "./pages/MyTarget";
import TeamTargets from "./pages/TeamTargets";
import PerformanceDashboard from "./pages/PerformanceDashboard";
import TargetAchievementAdvisor from "./pages/TargetAchievementAdvisor";
import AutoPlanRationale from "./pages/AutoPlanRationale";
import AutoPlanPreview from "./pages/AutoPlanPreview";
import AgenticMarketingPlanReview from "./pages/AgenticMarketingPlanReview";
import PendingPaymentsAll from "./pages/PendingPaymentsAll";
import JointSalesAnalytics from "./pages/JointSalesAnalytics";
import DistributorMaster from "./pages/DistributorMaster";
import AddDistributor from "./pages/AddDistributor";
import DistributorDetail from "./pages/DistributorDetail";
import EditDistributor from "./pages/EditDistributor";
import PrimaryOrders from "./pages/PrimaryOrders";
import ResetPassword from "./pages/ResetPassword";
import HelpCenter from "./pages/HelpCenter";
import HelpArticle from "./pages/HelpArticle";
import ChangePassword from "./pages/ChangePassword";
import StatusDashboard from "./pages/StatusDashboard";
import MapRedirect from "./pages/MapRedirect";
import AIFeaturesExport from "./pages/AIFeaturesExport";
import { TeamApprovals } from "./pages/TeamApprovals";
import { UsageReport } from "./pages/UsageReport";

// Distributor Portal Pages
import DistributorLogin from "./pages/distributor-portal/DistributorLogin";
import DistributorDashboard from "./pages/distributor-portal/DistributorDashboard";
import DMSLayout from "./pages/distributor-portal/DMSLayout";
import DMSHomePage from "./pages/distributor-portal/DMSHomePage";
import PrimaryOrdersList from "./pages/distributor-portal/PrimaryOrdersList";
import CreatePrimaryOrder from "./pages/distributor-portal/CreatePrimaryOrder";
import PrimaryOrderDetail from "./pages/distributor-portal/PrimaryOrderDetail";
import DistributorInventory from "./pages/distributor-portal/DistributorInventory";
import SecondarySales from "./pages/distributor-portal/SecondarySales";
import PackingList from "./pages/distributor-portal/PackingList";
import PackingListManagement from "./pages/distributor-portal/PackingListManagement";
import PackingListDetail from "./pages/distributor-portal/PackingListDetail";
import GoodsReceipt from "./pages/distributor-portal/GoodsReceipt";
import GoodsReceiptList from "./pages/distributor-portal/GoodsReceiptList";
import DistributorClaims from "./pages/distributor-portal/DistributorClaims";
import DistributorSupport from "./pages/distributor-portal/DistributorSupport";
import DistributorIdeas from "./pages/distributor-portal/DistributorIdeas";
import DistributorProfile from "./pages/distributor-portal/DistributorProfile";
import DistributorContactsPortal from "./pages/distributor-portal/DistributorContacts";
import DistributorFYPlanPage from "./pages/distributor-portal/DistributorFYPlan";
import RetailerReturns from "./pages/distributor-portal/RetailerReturns";
import CompanyReturns from "./pages/distributor-portal/CompanyReturns";
import InventoryLedger from "./pages/distributor-portal/InventoryLedger";
import PrimaryLedger from "./pages/distributor-portal/PrimaryLedger";
import VanReconciliation from "./pages/distributor-portal/VanReconciliation";
import VanDatabase from "./pages/distributor-portal/VanDatabase";
import PortalSchemeDetail from "./pages/distributor-portal/SchemeDetail";
import PortalGames from "./pages/distributor-portal/Games";
import PortalStockMovement from "./pages/distributor-portal/StockMovement";
import PortalStockTransfers from "./pages/distributor-portal/StockTransfers";
import VanStockPortal from "./pages/distributor-portal/VanStockPortal";
import StockAdjustments from "./pages/distributor-portal/StockAdjustments";
import RetailerLedger from "./pages/distributor-portal/RetailerLedger";
import RetailerLedgerDetail from "./pages/distributor-portal/RetailerLedgerDetail";
import CollectPayment from "./pages/distributor-portal/CollectPayment";
import SecondaryInvoiceList from "./pages/distributor-portal/SecondaryInvoiceList";
import SecondaryCollections from "./pages/distributor-portal/SecondaryCollections";
import SecondaryInvoiceCreate from "./pages/distributor-portal/SecondaryInvoiceCreate";
import RetailerFeedback from "./pages/distributor-portal/RetailerFeedback";
import StockHealthDashboard from "./pages/distributor-portal/StockHealthDashboard";
import GoodsReceiptNew from "./pages/distributor-portal/GoodsReceiptNew";
import PriceBookView from "./pages/distributor-portal/PriceBookView";
import PrimarySchemesView from "./pages/distributor-portal/PrimarySchemesView";
import PrimaryReturnCreate from "./pages/distributor-portal/PrimaryReturnCreate";
import DistributorNetwork from "./pages/distributor-portal/DistributorNetwork";
import NetworkChildDetail from "./pages/distributor-portal/NetworkChildDetail";
import DistributorPackingLists from "./pages/distributor-portal/DistributorPackingLists";
import DeliveryRun from "./pages/DeliveryRun";
import PackingListManagementPage from "./pages/PackingListManagement";
import MyDeliveriesPage from "./pages/MyDeliveries";
import PackingListDetailPage from "./pages/PackingListDetail";
import PackingListDispatchPage from "./pages/PackingListDispatchPage";

// ARCHIVED: Projects module hidden
// import ProjectsPage from "./pages/pm/ProjectsPage";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error: any) => {
        if (!navigator.onLine) return false;
        return failureCount < 2;
      },
      retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 30000),
      staleTime: 5 * 60 * 1000,
      gcTime: 10 * 60 * 1000,
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
    },
    mutations: {
      retry: false,
    },
  },
});

// Master data cache initializer - delayed to let UI render first
const MasterDataCacheInitializer = () => {
  const { cacheAllMasterData, warmCacheWithProgress, forceRefreshMasterData, isOnline } = useMasterDataCache();
  const { user } = useAuth();
  const lastWarmedRef = useRef<string | null>(null);
  const wasOnlineRef = useRef<boolean>(isOnline);

  // Offline→online transition: drop stale in-memory UOM caches, invalidate
  // React Query, and re-fetch the full unit list immediately.
  useEffect(() => {
    const wasOnline = wasOnlineRef.current;
    wasOnlineRef.current = isOnline;
    if (!user?.id) return;
    if (!wasOnline && isOnline) {
      (async () => {
        try {
          const { clearProductUnitsCache } = await import('@/lib/uomEngine');
          clearProductUnitsCache();
        } catch {}
        try { queryClient.invalidateQueries({ queryKey: ['uom'] }); } catch {}
        try { await forceRefreshMasterData(); } catch (e) {
          console.warn('[MasterDataCacheInitializer] online-transition refresh failed:', e);
        }
      })();
    }
  }, [isOnline, user?.id, forceRefreshMasterData]);

  useEffect(() => {
    if (!isOnline || !user?.id) return;

    // Guard against duplicate concurrent warms for the same user+online state.
    const warmKey = `${user.id}:${isOnline ? 'online' : 'offline'}`;
    if (lastWarmedRef.current === warmKey) return;
    lastWarmedRef.current = warmKey;

    const FRESHNESS_MS = 12 * 60 * 60 * 1000; // 12h

    const decideAndRun = async () => {
      let needsFullWarm = true;
      try {
        const readyAtRaw = localStorage.getItem('master_cache_ready_at');
        const cachedUser = localStorage.getItem('master_cache_user');
        const readyAt = readyAtRaw ? parseInt(readyAtRaw, 10) : 0;
        const isSameUser = cachedUser === user.id;
        const isFresh = readyAt > 0 && Date.now() - readyAt < FRESHNESS_MS;

        // Core store populated check
        let productsCount = 0;
        try {
          const products = await offlineStorage.getAll(STORES.PRODUCTS);
          productsCount = products?.length ?? 0;
        } catch {}

        if (isSameUser && isFresh && productsCount > 0) {
          needsFullWarm = false;
        }
      } catch (e) {
        console.warn('[MasterDataCacheInitializer] freshness check failed:', e);
      }

      if (!needsFullWarm) {
        // Persisted cache is used as-is; mark header green and do a lightweight non-blocking refresh.
        try { cacheWarmingStore.markReadyFromCache(); } catch {}
        try { cacheAllMasterData(); } catch (e) {
          console.warn('[MasterDataCacheInitializer] background refresh failed:', e);
        }
        return;
      }

      try {
        cacheAllMasterData();
        cacheWarmingStore.startBackgroundWarming();
        warmCacheWithProgress((stepId, status) => {
          cacheWarmingStore.updateStep(stepId, status);
        })
          .then(() => {
            try {
              localStorage.setItem('master_cache_ready_at', String(Date.now()));
              localStorage.setItem('master_cache_user', user.id);
            } catch {}
          })
          .catch((e) => console.warn('[MasterDataCacheInitializer] background warm failed:', e));
      } catch (e) {
        console.warn('[MasterDataCacheInitializer] warm start failed:', e);
      }
    };

    const timeoutId = setTimeout(() => { void decideAndRun(); }, 1500);
    return () => clearTimeout(timeoutId);
  }, [isOnline, user?.id, cacheAllMasterData, warmCacheWithProgress]);

  return null;
};

// Refresh an already-authorized browser's FCM token after authentication.
// Permission is never prompted here; the Profile toggle remains the only
// user-initiated permission request.
const WebPushInitializer = () => {
  const { user } = useAuth();
  const initializedForRef = useRef<string | null>(null);

  useEffect(() => {
    if (!user?.id || Capacitor.isNativePlatform()) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    if (initializedForRef.current === user.id) return;
    initializedForRef.current = user.id;

    void initWebPush(user.id).catch((error) => {
      initializedForRef.current = null;
      console.error('[Push] automatic web token refresh failed:', error);
    });
  }, [user?.id]);

  return null;
};

// The super admins have pages of their own, apart from the app: see src/superAdmin.
const SuperAdminApp = lazy(() => import('@/superAdmin/SuperAdminApp'));

const App = () => (
  isSuperAdminPage(window.location.pathname)
    ? <Suspense fallback={<LoadingScreen />}><SuperAdminApp /></Suspense>
    : <QuickappApp />
);

const QuickappApp = () => {
  useEffect(() => {
    // Only genuinely harmless browser noise is downgraded. Everything else is LOGGED
    // (so network/sync failures stay visible) but never blanks the app — render
    // crashes are handled by <ErrorBoundary> instead.
    const benign = ['resizeobserver loop', 'resizeobserver', 'script error', 'runtime.lasterror'];
    const isBenign = (msg?: string) => !!msg && benign.some(e => msg.toLowerCase().includes(e));

    const errorHandler = (event: ErrorEvent) => {
      const msg = event.error?.message || event.message || '';
      if (isBenign(msg)) { console.debug('Benign browser error ignored:', msg); event.preventDefault?.(); return; }
      console.error('Global error (logged, non-fatal):', event.error ?? event.message);
    };
    const rejectionHandler = (event: PromiseRejectionEvent) => {
      const message = event.reason?.message || event.reason?.toString() || '';
      if (isBenign(message)) { console.debug('Benign rejection ignored:', message); event.preventDefault(); return; }
      // Network/sync errors are meaningful in an offline-first app — log, do not suppress, do not blank UI.
      console.error('Unhandled rejection (logged, non-fatal):', event.reason);
    };

    window.addEventListener('error', errorHandler);
    window.addEventListener('unhandledrejection', rejectionHandler);
    return () => {
      window.removeEventListener('error', errorHandler);
      window.removeEventListener('unhandledrejection', rejectionHandler);
    };
  }, []);

  return (
    <I18nextProvider i18n={i18n}>
      <HelmetProvider>
      <QueryClientProvider client={queryClient}>
        <NetworkProvider>
          <AuthProvider>
            <CurrencyProvider>
            <FeatureProvider>
              <QAModeProvider>

                <TooltipProvider>
                  <BrowserRouter>
                    <RouteSEO />
                    <ScrollToTop />
                    <SlowConnectionBanner />
                    <AppContent />
                  </BrowserRouter>
                </TooltipProvider>
              </QAModeProvider>
            </FeatureProvider>
            </CurrencyProvider>

          </AuthProvider>
        </NetworkProvider>
      </QueryClientProvider>
      </HelmetProvider>
    </I18nextProvider>
  );
};

const AppContent = () => {
  const location = useLocation();
  useAndroidBackButton();
  useActivityTracker();
  useModuleUsageTracker();
  const { user, mustChangePassword, onPasswordChanged, dismissPasswordChange } = useAuth();
  const navigate = useNavigate();

  // QA-only: expose the app's real router to the QA automation engine so
  // automated actions can drive in-app navigation. Production builds never
  // register the navigator (isQAMode() returns false).
  useEffect(() => {
    if (isQAMode()) registerQANavigator(navigate);
  }, [navigate]);

  // QA-only: expose the manual-offline toggle on `window.__qaSetOffline`
  // so the Offline Sync test actions can flip network state without
  // requiring a UI control. Production builds skip this entirely.
  const { setManualOfflineMode } = useNetwork();
  useEffect(() => {
    if (!isQAMode()) return;
    (window as any).__qaSetOffline = (offline: boolean) => setManualOfflineMode(offline);
    return () => {
      try { delete (window as any).__qaSetOffline; } catch { /* no-op */ }
    };
  }, [setManualOfflineMode]);


  return (
    <>
      <MasterDataCacheInitializer />
      <WebPushInitializer />
      <Toaster />
      <Sonner />
      <TallyConnectionPopup />
      
      {/* Forced password change dialog - shows as modal overlay. Not over the
          reset page: someone who forgot their password cannot give the old one. */}
      {user && mustChangePassword && location.pathname !== '/reset-password' && (
        <ForcedPasswordChangeDialog 
          open={mustChangePassword} 
          userId={user.id}
          onPasswordChanged={onPasswordChanged}
          onDismiss={dismissPasswordChange}
        />
      )}
      
      <ErrorBoundary resetKey={location.pathname}>
      <Routes>
        {/* All routes - direct imports, no lazy loading for instant APK page loads */}
        <Route path="/" element={<LandingPage />} />
        <Route path="/features" element={<FeatureListPage />} />
        <Route path="/technology" element={<TechnologyPage />} />
        <Route path="/solutions/field-sales" element={<FieldSalesSolution />} />
        <Route path="/solutions/distributor-portal" element={<DistributorPortalSolution />} />
        
        <Route path="/solutions/van-sales" element={<VanSalesSolution />} />
        <Route path="/solutions/professional-services" element={<ProfessionalServicesSolution />} />
        <Route path="/pricing" element={<PricingPage />} />
        <Route path="/roi-calculator" element={<ROICalculator />} />
        <Route path="/insights" element={<InsightsPage />} />
        <Route path="/insights/migration-plan" element={<MigrationPlanPage />} />
        <Route path="/insights/migration-checklist" element={<MigrationChecklistPage />} />
        <Route path="/insights/implementation-toolkit" element={<ImplementationToolkitPage />} />
        <Route path="/insights/professional-services-roi" element={<ProfessionalServicesROIBlog />} />
        <Route path="/insights/professional-services-checklist" element={<ProfessionalServicesChecklistBlog />} />
        <Route path="/request-demo" element={<DemoRequestPage />} />
        <Route path="/contact" element={<ContactPage />} />
        <Route path="/privacy-policy" element={<PrivacyPolicyPage />} />
        {/* Website routes carried over from preprod production website */}
        <Route path="/solutions/retailer-portal" element={<RetailerPortalSolution />} />
        <Route path="/solutions/quick-locate" element={<QuickLocateSolution />} />
        <Route path="/insights/roi-tracker" element={<ROITrackerPage />} />
        <Route path="/connectors" element={<ConnectorsPage />} />
        <Route path="/impact" element={<ImpactPage />} />
        <Route path="/insights/why-quickapp" element={<WhyQuickappBlog />} />
        <Route path="/insights/bharath-beverages-case-study" element={<BharathBeveragesCaseStudy />} />
        <Route path="/blog/choosing-a-dms-guide" element={<ChoosingDMSGuideBlog />} />
        <Route path="/auth" element={<RoleBasedAuthPage />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/change-password" element={<ChangePassword />} />
        <Route path="/map-redirect" element={<MapRedirect />} />
        <Route path="/status" element={<StatusDashboard />} />
        <Route path="/ai-features-export" element={<AIFeaturesExport />} />
        <Route path="/auth/complete-profile" element={<CompleteProfile />} />
        <Route path="/dashboard" element={<ProtectedRoute><Index /></ProtectedRoute>} />
        <Route path="/employees" element={<ProtectedRoute><EmployeeDirectoryPage /></ProtectedRoute>} />
        <Route path="/influencers" element={<ProtectedRoute><InfluencersPage /></ProtectedRoute>} />
        <Route path="/influencers/:id" element={<ProtectedRoute><InfluencerDetailPage /></ProtectedRoute>} />
        <Route path="/communication-center" element={<ProtectedRoute><CommunicationCenter /></ProtectedRoute>} />
        <Route path="/influencer-portal/login" element={<InfluencerPortalLogin />} />
        <Route path="/influencer-portal" element={<InfluencerPortalHome />} />
        <Route path="/employee-portal/login" element={<EmployeePortalLogin />} />
        <Route path="/employee-portal" element={<EmployeePortalHome />} />
        <Route path="/copilot" element={<ProtectedRoute><Copilot /></ProtectedRoute>} />
        <Route path="/copilot/:threadId" element={<ProtectedRoute><Copilot /></ProtectedRoute>} />
        <Route path="/quickapp-ai" element={<ProtectedRoute><RoutePermissionGuard permissionPrefix="module_quickapp_ai" moduleName="QuickApp AI"><AiModuleShell /></RoutePermissionGuard></ProtectedRoute>}>
          <Route index element={<Navigate to="/quickapp-ai/chat" replace />} />
          <Route path="chat" element={<AiChatPage />} />
          <Route path="chat/:threadId" element={<AiChatPage />} />
          <Route path="workflows" element={<AiWorkflowsPage />} />
          <Route path="insights" element={<AiInsightsPage />} />
          <Route path="sahaya" element={<SahayaPage />} />
        </Route>
        
        
        <Route path="/admin" element={<ProtectedRoute><AdminDashboard /></ProtectedRoute>} />
        <Route path="/profile" element={<ProtectedRoute><UserProfile /></ProtectedRoute>} />
        <Route path="/admin-controls" element={<ProtectedRoute><AdminControls /></ProtectedRoute>} />
        <Route path="/feature-management" element={<ProtectedRoute><FeatureManagement /></ProtectedRoute>} />
        
        <Route path="/user_roles" element={<ProtectedRoute><UserRoles /></ProtectedRoute>} />
        <Route path="/security-management" element={<ProtectedRoute><SecurityManagement /></ProtectedRoute>} />
        <Route path="/product-management" element={<ProtectedRoute><ProductManagementPage /></ProtectedRoute>} />
        <Route path="/admin/uom-master" element={<ProtectedRoute><UomMasterPage /></ProtectedRoute>} />
        <Route path="/admin/beat-coordinator" element={<ProtectedRoute><BeatCoordinator /></ProtectedRoute>} />
        <Route path="/my-operations" element={<ProtectedRoute><MyOperations /></ProtectedRoute>} />
        <Route path="/scheme-management" element={<ProtectedRoute><SchemeMasterPage /></ProtectedRoute>} />
        <Route path="/scheme-analytics/:id" element={<ProtectedRoute><SchemeAnalytics /></ProtectedRoute>} />
        <Route path="/attendance-management" element={<ProtectedRoute><AttendanceManagement /></ProtectedRoute>} />
        <Route path="/feedback-management" element={<ProtectedRoute><FeedbackManagement /></ProtectedRoute>} />
        <Route path="/competition-master" element={<ProtectedRoute><CompetitionMaster /></ProtectedRoute>} />
        <Route path="/competition-master/:competitorId" element={<ProtectedRoute><CompetitorDetail /></ProtectedRoute>} />
        <Route path="/retailer/:id" element={<RetailerDetail />} />
<Route path="/territories-and-distributors" element={<ProtectedRoute><TerritoriesAndDistributors /></ProtectedRoute>} />
        <Route path="/territory/:id" element={<ProtectedRoute><TerritoryDetail /></ProtectedRoute>} />
        <Route path="/admin-expense-management" element={<ProtectedRoute><AdminExpenseManagement /></ProtectedRoute>} />
        <Route path="/operations" element={<ProtectedRoute><Operations /></ProtectedRoute>} />
        <Route path="/operations/edited-orders" element={<ProtectedRoute><EditedOrders /></ProtectedRoute>} />
        <Route path="/visit-planner" element={<ProtectedRoute><VisitPlanner /></ProtectedRoute>} />
        <Route path="/visits" element={<ProtectedRoute><BeatPlanning /></ProtectedRoute>} />
        <Route path="/beat-planning" element={<ProtectedRoute><BeatPlanning /></ProtectedRoute>} />
        <Route path="/visits/retailers" element={<ProtectedRoute><MyVisits /></ProtectedRoute>} />
        <Route path="/order-entry" element={<ProtectedRoute><OrderEntry /></ProtectedRoute>} />
        <Route path="/counter-sales" element={<ProtectedRoute><CounterSales /></ProtectedRoute>} />
        <Route path="/event-create" element={<ProtectedRoute><EventCreate /></ProtectedRoute>} />
        <Route path="/event/:id/edit" element={<ProtectedRoute><EventCreate /></ProtectedRoute>} />
        <Route path="/event/:id/orders" element={<ProtectedRoute><EventOrders /></ProtectedRoute>} />
        <Route path="/event/:id/stock" element={<ProtectedRoute><EventStockTracker /></ProtectedRoute>} />
        <Route path="/event/:id/summary" element={<ProtectedRoute><EventSummary /></ProtectedRoute>} />
        <Route path="/cart" element={<ProtectedRoute><Cart /></ProtectedRoute>} />
        <Route path="/my-beats" element={<ProtectedRoute><MyBeats /></ProtectedRoute>} />
        <Route path="/beats/transfer" element={<ProtectedRoute><MassBeatTransfer /></ProtectedRoute>} />
        <Route path="/beats/designer" element={<ProtectedRoute><BeatDesigner /></ProtectedRoute>} />
        <Route path="/today-summary" element={<ProtectedRoute><TodaySummary /></ProtectedRoute>} />
        <Route path="/uom-quantity-report" element={<ProtectedRoute><UomQuantityReportPage /></ProtectedRoute>} />
        <Route path="/add-retailer" element={<ProtectedRoute><AddRetailer /></ProtectedRoute>} />
        <Route path="/attendance" element={<ProtectedRoute><Attendance /></ProtectedRoute>} />
        <Route path="/team-approvals" element={<ProtectedRoute><TeamApprovals /></ProtectedRoute>} />
        <Route path="/my-retailers" element={<ProtectedRoute><MyRetailers /></ProtectedRoute>} />
        <Route path="/my-target" element={<ProtectedRoute><MyTarget /></ProtectedRoute>} />
        <Route path="/performance-dashboard" element={<ProtectedRoute><PerformanceDashboard /></ProtectedRoute>} />
        <Route path="/target-advisor" element={<ProtectedRoute><TargetAchievementAdvisor /></ProtectedRoute>} />
        <Route path="/auto-plan-rationale" element={<ProtectedRoute><AutoPlanRationale /></ProtectedRoute>} />
        <Route path="/auto-plan-preview" element={<ProtectedRoute><AutoPlanPreview /></ProtectedRoute>} />
        <Route path="/agentic-marketing-plan" element={<ProtectedRoute><AgenticMarketingPlanReview /></ProtectedRoute>} />
        <Route path="/admin/target-vs-actual" element={<ProtectedRoute><TargetVsActual /></ProtectedRoute>} />
        
        <Route path="/create-beat" element={<ProtectedRoute><CreateBeat /></ProtectedRoute>} />
        <Route path="/beat/:id" element={<ProtectedRoute><BeatDetail /></ProtectedRoute>} />
        <Route path="/visit/:id" element={<ProtectedRoute><VisitDetail /></ProtectedRoute>} />
        <Route path="/beat-analytics" element={<ProtectedRoute><BeatAnalytics /></ProtectedRoute>} />
        <Route path="/add-records" element={<ProtectedRoute><AddRecords /></ProtectedRoute>} />
        <Route path="/add-beat" element={<ProtectedRoute><AddBeat /></ProtectedRoute>} />
        <Route path="/expenses" element={<ProtectedRoute><MyExpenses /></ProtectedRoute>} />
        <Route path="/expenses/approvals" element={<ProtectedRoute><ExpenseApprovals /></ProtectedRoute>} />
        <Route path="/leaderboard" element={<ProtectedRoute><Leaderboard /></ProtectedRoute>} />
        <Route path="/game-policy" element={<ProtectedRoute><GamePolicy /></ProtectedRoute>} />
        <Route path="/game/:actionId" element={<ProtectedRoute><GameDetails /></ProtectedRoute>} />
        <Route path="/activities-info" element={<ProtectedRoute><ActivitiesInfo /></ProtectedRoute>} />
        <Route path="/badges-info" element={<ProtectedRoute><BadgesInfo /></ProtectedRoute>} />
        <Route path="/performance" element={<ProtectedRoute><Performance /></ProtectedRoute>} />
        
        <Route path="/competency-dashboard" element={<ProtectedRoute><CompetencyDashboard /></ProtectedRoute>} />
        <Route path="/competency/:competencyId" element={<ProtectedRoute><CompetencyDetail /></ProtectedRoute>} />
        <Route path="/team-competency" element={<ProtectedRoute><TeamCompetency /></ProtectedRoute>} />
        <Route path="/competency-admin" element={<ProtectedRoute><CompetencyAdmin /></ProtectedRoute>} />
        <Route path="/analytics" element={<ProtectedRoute><Analytics /></ProtectedRoute>} />
        <Route path="/schemes" element={<ProtectedRoute><Schemes /></ProtectedRoute>} />
        
        <Route path="/branding-requests" element={<ProtectedRoute><BrandingRequests /></ProtectedRoute>} />
        <Route path="/admin/hierarchy-targets" element={<Navigate to="/admin/target-vs-actual?mode=hierarchy" replace />} />
        <Route path="/vendors" element={<ProtectedRoute><Vendors /></ProtectedRoute>} />
        <Route path="/gps-track" element={<ProtectedRoute><GPSTrack /></ProtectedRoute>} />
        <Route path="/gps-track-management" element={<ProtectedRoute><GPSTrackManagement /></ProtectedRoute>} />
        <Route path="/retail-management" element={<ProtectedRoute><RetailManagement /></ProtectedRoute>} />
        <Route path="/van-sales-management" element={<ProtectedRoute><VanSalesManagement /></ProtectedRoute>} />
        <Route path="/gamification-admin/*" element={<ProtectedRoute><GamificationAdmin /></ProtectedRoute>} />
        <Route path="/credit-management" element={<ProtectedRoute><CreditManagement /></ProtectedRoute>} />
        <Route path="/retailer-loyalty-admin" element={<ProtectedRoute><RetailerLoyaltyAdmin /></ProtectedRoute>} />
        <Route path="/retailer-loyalty" element={<ProtectedRoute><RetailerLoyalty /></ProtectedRoute>} />
        <Route path="/invoice-management" element={<ProtectedRoute><InvoiceManagement /></ProtectedRoute>} />
        <Route path="/credit-note/create" element={<ProtectedRoute><CreditNoteCreate /></ProtectedRoute>} />
        <Route path="/company-profile" element={<ProtectedRoute><CompanyProfile /></ProtectedRoute>} />
        <Route path="/pending-payments-all" element={<ProtectedRoute><PendingPaymentsAll /></ProtectedRoute>} />
        <Route path="/admin/performance-module" element={<ProtectedRoute><PerformanceModuleAdmin /></ProtectedRoute>} />
        <Route path="/admin/price-books" element={<ProtectedRoute><PriceBookAdmin /></ProtectedRoute>} />
        <Route path="/admin/price-books/:id" element={<ProtectedRoute><PriceBookDetail /></ProtectedRoute>} />
        <Route path="/admin/price-simulator" element={<ProtectedRoute><PriceSimulator /></ProtectedRoute>} />
        <Route path="/my-targets" element={<ProtectedRoute><MyTargets /></ProtectedRoute>} />
        <Route path="/team-targets" element={<ProtectedRoute><TeamTargets /></ProtectedRoute>} />
        <Route path="/joint-sales-analytics" element={<ProtectedRoute><JointSalesAnalytics /></ProtectedRoute>} />
        <Route path="/usage-report" element={<ProtectedRoute><UsageReport /></ProtectedRoute>} />
        <Route path="/features/beat-planning" element={<BeatPlanningFeature />} />
        <Route path="/features/retailer-management" element={<RetailerManagementFeature />} />
        <Route path="/features/visit-scheduling" element={<VisitSchedulingFeature />} />
        <Route path="/features/sales-analytics" element={<SalesAnalyticsFeature />} />
        <Route path="/features/performance-tracking" element={<PerformanceTrackingFeature />} />
        <Route path="/features/growth-analytics" element={<GrowthAnalyticsFeature />} />
        <Route path="/onboarding" element={<ProtectedRoute><EmployeeOnboarding /></ProtectedRoute>} />
        <Route path="/employee-360" element={<ProtectedRoute><Employee360 /></ProtectedRoute>} />
        <Route path="/recycle-bin" element={<ProtectedRoute><RecycleBin /></ProtectedRoute>} />
        <Route path="/admin/recycle-bin" element={<ProtectedRoute><RecycleBinAdmin /></ProtectedRoute>} />
        <Route path="/admin/distributor-portal" element={<ProtectedRoute><DistributorPortalAdmin /></ProtectedRoute>} />
        <Route path="/admin/zoho-sync" element={<ProtectedRoute><ZohoBooksSync /></ProtectedRoute>} />
        <Route path="/admin/pincode-master" element={<ProtectedRoute><PincodeMasterPage /></ProtectedRoute>} />
        <Route path="/admin/pincode-master/:pincode" element={<ProtectedRoute><PincodeDetailPage /></ProtectedRoute>} />
        <Route path="/admin/tax-master" element={<ProtectedRoute><TaxMaster /></ProtectedRoute>} />
        <Route path="/admin/retailer-external-db" element={<ProtectedRoute><RetailerExternalDBPage /></ProtectedRoute>} />
        <Route path="/admin/retailer-unsorted" element={<ProtectedRoute><RetailerUnsortedPage /></ProtectedRoute>} />
        <Route path="/admin/notification-rules" element={<ProtectedRoute><NotificationRulesAdmin /></ProtectedRoute>} />
        <Route path="/notifications/history" element={<ProtectedRoute><NotificationHistory /></ProtectedRoute>} />
        <Route path="/notifications/:id" element={<ProtectedRoute><NotificationDetail /></ProtectedRoute>} />
        <Route path="/admin/activity-types" element={<ProtectedRoute><ActivityTypeManagement /></ProtectedRoute>} />
        <Route path="/admin/activity-coordinator" element={<ProtectedRoute><ActivityCoordinator /></ProtectedRoute>} />
        <Route path="/admin/sync-health" element={<ProtectedRoute><SyncHealth /></ProtectedRoute>} />
        <Route path="/admin/connectors" element={<ProtectedRoute><TallyConnector /></ProtectedRoute>} />
        <Route path="/admin/zoho-payments" element={<ProtectedRoute><ZohoPaymentsSandbox /></ProtectedRoute>} />
        <Route path="/admin/db-health" element={<ProtectedRoute><DbHealth /></ProtectedRoute>} />
        <Route path="/distributor-master" element={<ProtectedRoute><DistributorMaster /></ProtectedRoute>} />
        <Route path="/add-distributor" element={<ProtectedRoute><AddDistributor /></ProtectedRoute>} />
        <Route path="/distributor/:id" element={<ProtectedRoute><DistributorDetail /></ProtectedRoute>} />
        <Route path="/edit-distributor/:id" element={<ProtectedRoute><EditDistributor /></ProtectedRoute>} />
        <Route path="/primary-orders" element={<ProtectedRoute><PrimaryOrders /></ProtectedRoute>} />
        <Route path="/my-deliveries" element={<ProtectedRoute><MyDeliveriesPage /></ProtectedRoute>} />
        <Route path="/help-center" element={<ProtectedRoute><HelpCenter /></ProtectedRoute>} />
        <Route path="/help-center/:articleId" element={<ProtectedRoute><HelpArticle /></ProtectedRoute>} />

        {/* Distributor Portal Routes */}
        <Route path="/distributor-portal" element={<Navigate to="/distributor-portal/login" replace />} />
        <Route path="/distributor-portal/login" element={<DistributorLogin />} />
        
        {/* DMS Layout with persistent sidebar */}
        <Route path="/distributor-portal" element={<DMSLayout />}>
          <Route path="dashboard" element={<DMSHomePage />} />
          <Route path="primary-orders" element={<PrimaryOrdersList />} />
          <Route path="create-primary-order" element={<CreatePrimaryOrder />} />
          <Route path="primary-order/:id" element={<PrimaryOrderDetail />} />
          <Route path="primary-order/:id/edit" element={<CreatePrimaryOrder />} />
          <Route path="inventory" element={<DistributorInventory />} />
          <Route path="secondary-sales" element={<SecondarySales />} />
          <Route path="packing-list" element={<PackingList />} />
          <Route path="packing-list-management" element={<PackingListManagement />} />
          <Route path="packing-list/:id" element={<PackingListDetail />} />
          <Route path="packing-list/:id/dispatch" element={<PackingListDispatchPage bare />} />
          <Route path="goods-receipt/:orderId" element={<GoodsReceiptNew />} />
          <Route path="goods-receipt" element={<GoodsReceiptList />} />
          <Route path="claims" element={<DistributorClaims />} />
          <Route path="support" element={<DistributorSupport />} />
          <Route path="ideas" element={<DistributorIdeas />} />
          <Route path="profile" element={<DistributorProfile />} />
          <Route path="contacts" element={<DistributorContactsPortal />} />
          <Route path="fy-plan" element={<DistributorFYPlanPage />} />
          <Route path="returns" element={<RetailerReturns />} />
          <Route path="company-returns" element={<CompanyReturns />} />
          <Route path="inventory-ledger" element={<InventoryLedger />} />
          <Route path="van-reconciliation" element={<VanReconciliation />} />
          {/* Van sales is its own group in the portal nav now, so the fleet
              and its stock live beside reconciliation rather than only in
              the company admin panel. */}
          <Route path="vans" element={<VanDatabase />} />
          <Route path="van-stock" element={<VanStockPortal />} />
          <Route path="stock-adjustments" element={<StockAdjustments />} />
          <Route path="retailer-ledger" element={<RetailerLedger />} />
          <Route path="primary-ledger" element={<PrimaryLedger />} />
          <Route path="retailer-ledger/:retailerId" element={<RetailerLedgerDetail />} />
          <Route path="collect-payment" element={<CollectPayment />} />
          <Route path="secondary-invoices" element={<SecondaryInvoiceList />} />
          <Route path="secondary-collections" element={<SecondaryCollections />} />
          <Route path="secondary-invoices/create" element={<SecondaryInvoiceCreate />} />
          <Route path="retailer-feedback" element={<RetailerFeedback />} />
          <Route path="stock-health" element={<StockHealthDashboard />} />
          <Route path="price-book" element={<PriceBookView />} />
          <Route path="schemes" element={<PrimarySchemesView />} />
          {/* Same analytics component the company sees in Scheme
              Management, scoped to this distributor by RLS. */}
          <Route path="schemes/:id" element={<PortalSchemeDetail />} />
          {/* Reward games, scoped to this distributor's own sales team. */}
          <Route path="games" element={<PortalGames />} />
          {/* Opening / movement / closing for any day, week or month. */}
          <Route path="stock-movement" element={<PortalStockMovement />} />
          <Route path="stock-transfers" element={<PortalStockTransfers />} />
          <Route path="create-return" element={<PrimaryReturnCreate />} />
          <Route path="packing-lists" element={<DistributorPackingLists />} />
          <Route path="network" element={<DistributorNetwork />} />
          <Route path="network/:childId" element={<NetworkChildDetail />} />
        </Route>

        {/* D-1 Delivery Module Routes - Main App */}
        <Route path="/packing-list-management" element={<ProtectedRoute><PackingListManagementPage /></ProtectedRoute>} />
        <Route path="/packing-list/:id" element={<ProtectedRoute><PackingListDetailPage /></ProtectedRoute>} />
        <Route path="/packing-list/:id/dispatch" element={<ProtectedRoute><PackingListDispatchPage /></ProtectedRoute>} />
        <Route path="/delivery-run" element={<ProtectedRoute><DeliveryRun /></ProtectedRoute>} />


        {/* ARCHIVED: Projects module hidden
        <Route path="/projects" element={<ProtectedRoute><ProjectsPage /></ProtectedRoute>} />
        <Route path="/projects/:id" element={<ProtectedRoute><ProjectDetailPage /></ProtectedRoute>} />
        <Route path="/projects/:id/resources/:resourceId" element={<ProtectedRoute><ResourceDetailPage /></ProtectedRoute>} />
        <Route path="/templates" element={<ProtectedRoute><TemplatesPage /></ProtectedRoute>} />
        <Route path="/templates/:id" element={<ProtectedRoute><TemplateBuilderPage /></ProtectedRoute>} />
        */}

        {/* Customer Portal Routes */}
        <Route path="/customer-portal" element={<Navigate to="/customer-portal/login" replace />} />
        <Route path="/customer-portal/login" element={<CustomerLogin />} />
        <Route path="/customer-portal" element={<CustomerLayout />}>
          <Route path="home" element={<CustomerHome />} />
          <Route path="catalog" element={<CustomerCatalog />} />
          <Route path="cart" element={<CustomerCart />} />
          <Route path="orders" element={<CustomerOrders />} />
          <Route path="orders/:orderId" element={<CustomerOrderDetail />} />
          <Route path="order-success/:orderId" element={<CustomerOrderSuccess />} />
          <Route path="chat" element={<CustomerChat />} />
          <Route path="schemes" element={<CustomerSchemes />} />
          <Route path="reports" element={<CustomerReports />} />
          <Route path="prices" element={<CustomerPrices />} />
          <Route path="notifications" element={<CustomerNotifications />} />
        </Route>
        <Route path="/customer-portal/*" element={<Navigate to="/customer-portal/login" replace />} />

        {isQAModeEnv() && (
          <>
            <Route
              path="/qa/run-tests"
              element={
                <ProtectedRoute>
                  <Suspense fallback={<LoadingScreen />}>
                    <RunTestsScreen />
                  </Suspense>
                </ProtectedRoute>
              }
            />
            <Route
              path="/qa/run-tests/automated"
              element={
                <ProtectedRoute>
                  <Suspense fallback={<LoadingScreen />}>
                    <AutomatedTestsScreen />
                  </Suspense>
                </ProtectedRoute>
              }
            />
            <Route
              path="/qa/run-tests/custom"
              element={
                <ProtectedRoute>
                  <Suspense fallback={<LoadingScreen />}>
                    <CustomTestScreen />
                  </Suspense>
                </ProtectedRoute>
              }
            />
            <Route
              path="/qa/run-tests/results"
              element={
                <ProtectedRoute>
                  <Suspense fallback={<LoadingScreen />}>
                    <TestResultsScreen />
                  </Suspense>
                </ProtectedRoute>
              }
            />
          </>
        )}
        <Route path="*" element={<NotFound />} />
      </Routes>
      </ErrorBoundary>
    </>
  );
};

export default App;
