import { useState, useEffect, useCallback } from 'react';
import { fullNameProps } from "@/lib/displayName";
import { useNavigate, useLocation, Outlet } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Separator } from '@/components/ui/separator';
import {
  Home,
  Package,
  ShoppingCart,
  ClipboardList,
  RotateCcw,
  FileText,
  Receipt,
  Headphones,
  Lightbulb,
  Building,
  Users,
  Target,
  Trophy,
  Scale,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  X,
  ChevronRight,
  Wallet,
  Box,
  Truck,
  BarChart3,
  Settings,
  Bell,
  Plus,
  TrendingUp,
  ShieldCheck,
  MessageSquare,
  Activity,
  Network,
  PackageCheck,
  ArrowLeftRight,
  IndianRupee,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { AnnouncementBanners } from '@/components/notifications/AnnouncementBanners';
import { PerformanceBanners } from '@/components/notifications/PerformanceBanners';

interface DistributorUser {
  id: string;
  full_name: string;
  role: string;
  distributor_id: string;
  is_impersonated?: boolean;
  distributors?: { name: string; logo_url?: string | null };
}

interface NavItem {
  label: string;
  icon: React.ElementType;
  path: string;
  badge?: number;
  /** A parent's pages. The parent itself is not a destination. */
  children?: NavItem[];
}

/** Does this item, or anything under it at any depth, point at `pathname`? */
const holdsPath = (item: NavItem, pathname: string): boolean =>
  (item.children ?? []).some((c) => c.path === pathname || holdsPath(c, pathname));

/**
 * The sidebar, grouped by what a person is trying to do.
 *
 * Everything used to sit in one flat list of twelve, with Stock Adjustments
 * and Inventory Ledger stranded in a second list below the New Order button
 * -- so the stock pages were spread across three places and "Inventory" was
 * just one of them rather than the thing that held them.
 */
const mainNavItems: NavItem[] = [
  { label: 'Home', icon: Home, path: '/distributor-portal/dashboard' },
  {
    // What you buy from the company, and what you owe them for it.
    label: 'Primary', icon: ClipboardList, path: '/distributor-portal/primary-orders',
    children: [
      { label: 'Primary Orders', icon: ClipboardList, path: '/distributor-portal/primary-orders' },
      /* A goods receipt IS a primary-order document: all 16 ever raised are
         against one, and none against anything else. It lands stock in
         inventory, but the act is "my order arrived" -- so it sits with the
         order it closes, not with the stock reports. */
      { label: 'Goods Receipt', icon: Box, path: '/distributor-portal/goods-receipt' },
      { label: 'Primary Ledger', icon: Wallet, path: '/distributor-portal/primary-ledger' },
      { label: 'Primary Price Book', icon: FileText, path: '/distributor-portal/price-book' },
    ],
  },
  {
    // What you sell to retailers, and what they owe you. The mirror image.
    label: 'Secondary', icon: ShoppingCart, path: '/distributor-portal/secondary-sales',
    children: [
      { label: 'Secondary Sales', icon: ShoppingCart, path: '/distributor-portal/secondary-sales' },
      { label: 'Secondary Invoice', icon: Receipt, path: '/distributor-portal/secondary-invoices' },
      { label: 'Collections', icon: IndianRupee, path: '/distributor-portal/secondary-collections' },
      { label: 'Retailer Ledger', icon: FileText, path: '/distributor-portal/retailer-ledger' },
      { label: 'Retailer Feedback', icon: MessageSquare, path: '/distributor-portal/retailer-feedback' },
    ],
  },
  {
    /* Everything to do with stock lives under this one heading. Six entries
       side by side mixed the screens a storekeeper works in with the reports
       a manager reads, and every new report would have landed in the same
       list until it stopped being readable -- so the reports are a group of
       their own, one level in, rather than a second heading of equal weight.
       No route changed when they moved, so every existing link, bookmark and
       deep link still lands where it did. */
    label: 'Inventory', icon: Package, path: '/distributor-portal/inventory',
    children: [
      { label: 'Stock Overview', icon: Package, path: '/distributor-portal/inventory' },
      { label: 'Stock Adjustments', icon: BarChart3, path: '/distributor-portal/stock-adjustments' },
      { label: 'Stock Transfers', icon: ArrowLeftRight, path: '/distributor-portal/stock-transfers' },
      {
        /* Things you READ about stock. An ageing, valuation or stock-out
           report belongs here when it is built. */
        label: 'Inventory Reports', icon: TrendingUp, path: '/distributor-portal/stock-movement',
        children: [
          { label: 'Stock Movement', icon: Scale, path: '/distributor-portal/stock-movement' },
          { label: 'Stock Health', icon: Activity, path: '/distributor-portal/stock-health' },
          { label: 'Inventory Ledger', icon: FileText, path: '/distributor-portal/inventory-ledger' },
        ],
      },
    ],
  },
  {
    /* Van sales is its own trade, not a corner of Inventory. Reconciliation
       used to hang off the Inventory group while the fleet itself and its
       stock lived only in the company admin panel, so a distributor could
       see that its van had gone wrong without being able to see the van. */
    label: 'Van Sales', icon: Truck, path: '/distributor-portal/vans',
    children: [
      { label: 'Van Database', icon: Truck, path: '/distributor-portal/vans' },
      { label: 'Van Stock', icon: Package, path: '/distributor-portal/van-stock' },
      { label: 'Van Reconciliation', icon: Activity, path: '/distributor-portal/van-reconciliation' },
    ],
  },
  { label: 'Schemes', icon: Target, path: '/distributor-portal/schemes' },
  { label: 'Games', icon: Trophy, path: '/distributor-portal/games' },
  { label: 'Packing Lists', icon: PackageCheck, path: '/distributor-portal/packing-lists' },
  { label: 'Network', icon: Network, path: '/distributor-portal/network' },
];

const returnsNavItems: NavItem[] = [
  { label: 'Retailer Returns', icon: RotateCcw, path: '/distributor-portal/returns' },
  { label: 'Company Returns', icon: Truck, path: '/distributor-portal/company-returns' },
  { label: 'Create Return Note', icon: RotateCcw, path: '/distributor-portal/create-return' },
];

const supportNavItems: NavItem[] = [
  { label: 'Claims', icon: FileText, path: '/distributor-portal/claims' },
  { label: 'Support', icon: Headphones, path: '/distributor-portal/support' },
  { label: 'Ideas', icon: Lightbulb, path: '/distributor-portal/ideas' },
];

const settingsNavItems: NavItem[] = [
  { label: 'Business Profile', icon: Building, path: '/distributor-portal/profile' },
  { label: 'Team', icon: Users, path: '/distributor-portal/contacts' },
  { label: 'FY Plan', icon: Target, path: '/distributor-portal/fy-plan' },
];

const DMSLayout = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState<DistributorUser | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  /** Desktop only: narrow the sidebar to its icons. Remembered, because
   *  whoever wants the width back for a wide table wants it back tomorrow. */
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem("dmsSidebarCollapsed") === "1"; } catch { return false; }
  });
  const toggleCollapsed = () => {
    setCollapsed(v => {
      const next = !v;
      try { localStorage.setItem("dmsSidebarCollapsed", next ? "1" : "0"); } catch { /* private window */ }
      return next;
    });
  };
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const initializeUser = async () => {
      // Check for impersonate URL param which signals new tab from admin
      const urlParams = new URLSearchParams(window.location.search);
      const isImpersonateRequest = urlParams.get('impersonate') === 'true';
      
      if (isImpersonateRequest) {
        // Retry multiple times to handle localStorage sync delays across tabs
        const MAX_RETRIES = 5;
        const RETRY_DELAY = 300;
        
        for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
          // Wait before checking (localStorage needs time to sync across tabs)
          await new Promise(resolve => setTimeout(resolve, RETRY_DELAY));
          
          const pendingImpersonation = localStorage.getItem('pending_impersonation');
          if (pendingImpersonation) {
            try {
              const impersonationData = JSON.parse(pendingImpersonation);
              // Extend validity to 60 seconds for slow connections
              if (Date.now() - impersonationData.timestamp < 60000) {
                localStorage.setItem('distributor_user', JSON.stringify(impersonationData.distributorUser));
                localStorage.setItem('distributor_id', impersonationData.distributorId);
                sessionStorage.setItem('admin_impersonation', JSON.stringify({
                  adminUserId: impersonationData.adminUserId,
                  returnUrl: impersonationData.returnUrl,
                  impersonatedUser: impersonationData.impersonatedUser,
                }));
                localStorage.removeItem('pending_impersonation');
                setUser(impersonationData.distributorUser);
                setLoading(false);
                
                // Clear the URL param
                window.history.replaceState({}, '', window.location.pathname);
                
                toast.success(`Viewing portal as ${impersonationData.impersonatedUser}`, {
                  description: 'Admin viewing mode active',
                });
                return;
              }
            } catch (e) {
              console.error('Failed to parse impersonation data:', e);
            }
          }
          
          console.log(`Impersonation attempt ${attempt + 1}/${MAX_RETRIES}: data not found yet`);
        }
        
        // All retries exhausted - show error and redirect
        console.error('Impersonation failed: Could not find session data after retries');
        toast.error('Failed to load portal session', {
          description: 'Please try again or log in manually',
        });
        localStorage.removeItem('pending_impersonation');
        navigate('/distributor-portal/login');
        return;
      }
      
      // Non-impersonation flow - check for existing session
      const pendingImpersonation = localStorage.getItem('pending_impersonation');
      if (pendingImpersonation) {
        try {
          const impersonationData = JSON.parse(pendingImpersonation);
          if (Date.now() - impersonationData.timestamp < 60000) {
            localStorage.setItem('distributor_user', JSON.stringify(impersonationData.distributorUser));
            localStorage.setItem('distributor_id', impersonationData.distributorId);
            sessionStorage.setItem('admin_impersonation', JSON.stringify({
              adminUserId: impersonationData.adminUserId,
              returnUrl: impersonationData.returnUrl,
              impersonatedUser: impersonationData.impersonatedUser,
            }));
            localStorage.removeItem('pending_impersonation');
            setUser(impersonationData.distributorUser);
            setLoading(false);
            
            toast.success(`Viewing portal as ${impersonationData.impersonatedUser}`, {
              description: 'Admin viewing mode active',
            });
            return;
          }
        } catch (e) {
          console.error('Failed to parse impersonation data:', e);
        }
        localStorage.removeItem('pending_impersonation');
      }

      const storedUser = localStorage.getItem('distributor_user');
      if (!storedUser) {
        navigate('/distributor-portal/login');
        return;
      }
      const parsed = JSON.parse(storedUser);
      setUser(parsed);
      setLoading(false);
      // The cached copy is a snapshot taken at login, so a logo or name
      // changed since then would never appear. Render from the cache for
      // speed, then correct it from the database.
      refreshDistributor(parsed);
    };
    
    initializeUser();
  }, [navigate]);

  /** Pull the distributor's current details over the cached snapshot. */
  const refreshDistributor = useCallback(async (current: DistributorUser | null) => {
    const id = current?.distributor_id || localStorage.getItem('distributor_id');
    if (!id) return;
    const { data, error } = await supabase
      .from('distributors')
      .select('id, name, logo_url')
      .eq('id', id)
      .maybeSingle();
    if (error || !data) return;

    setUser(prev => {
      if (!prev) return prev;
      const merged = { ...prev, distributors: { ...(prev.distributors || {}), ...data } };
      try { localStorage.setItem('distributor_user', JSON.stringify(merged)); } catch { /* private window */ }
      return merged as DistributorUser;
    });
  }, []);

  // A logo uploaded on the profile screen should appear in the sidebar at
  // once, not after the next sign-in.
  useEffect(() => {
    const onChanged = () => refreshDistributor(null);
    window.addEventListener('distributor-profile-updated', onChanged);
    return () => window.removeEventListener('distributor-profile-updated', onChanged);
  }, [refreshDistributor]);

  const handleLogout = async () => {
    const impersonationData = sessionStorage.getItem('admin_impersonation');
    const storedUser = localStorage.getItem('distributor_user');
    const isImpersonated = storedUser ? JSON.parse(storedUser).is_impersonated : false;

    if (isImpersonated && impersonationData) {
      localStorage.removeItem('distributor_user');
      localStorage.removeItem('distributor_id');
      sessionStorage.removeItem('admin_impersonation');
      toast.success('Exited impersonation mode');
      window.close();
      return;
    }

    await supabase.auth.signOut();
    localStorage.removeItem('distributor_user');
    localStorage.removeItem('distributor_id');
    navigate('/distributor-portal/login');
    toast.success('Logged out successfully');
  };

  const NavLink = ({ item, mini = false, nested = false }:
    { item: NavItem; mini?: boolean; nested?: boolean }) => {
    const isActive = location.pathname === item.path;
    return (
      <button
        onClick={() => {
          navigate(item.path);
          setSidebarOpen(false);
        }}
        className={cn(
          "w-full flex items-center gap-3 rounded-lg text-sm font-medium transition-all",
          mini ? "relative justify-center px-0 py-2.5" : "px-3 py-2.5",
          nested && !mini && "py-2 text-[13px]",
          isActive
            ? "bg-primary text-primary-foreground shadow-md"
            : "text-muted-foreground hover:bg-muted hover:text-foreground"
        )}
        title={mini ? item.label : undefined}
      >
        <item.icon className={cn("flex-shrink-0", nested && !mini ? "w-4 h-4" : "w-5 h-5")} />
        {!mini && <span className="flex-1 text-left">{item.label}</span>}
        {item.badge && item.badge > 0 && (
          <span className={cn(
            "bg-destructive text-destructive-foreground rounded-full",
            mini
              ? "absolute top-1 right-1 h-2 w-2 p-0"
              : "px-2 py-0.5 text-xs",
          )}>
            {!mini && item.badge}
          </span>
        )}
        {isActive && !mini && <ChevronRight className="w-4 h-4" />}
      </button>
    );
  };

  /**
   * A nav item that holds other pages.
   *
   * Opens itself whenever one of its pages is the current one, so arriving by
   * link or reload does not leave the sidebar claiming you are somewhere else.
   * Collapsed, it is a single row; there is no separate landing page to visit,
   * because the first child already is one.
   */
  const NavGroup = ({ item, mini = false, depth = 0 }:
    { item: NavItem; mini?: boolean; depth?: number }) => {
    // The whole subtree, not just the children: a page two levels down has to
    // open both groups above it, or arriving by link leaves the sidebar
    // claiming you are somewhere else.
    const holdsCurrent = holdsPath(item, location.pathname);
    const [open, setOpen] = useState(holdsCurrent);
    useEffect(() => { if (holdsCurrent) setOpen(true); }, [holdsCurrent]);

    // Collapsed to icons there is no room for a sub-list, so the parent
    // behaves as a link to the page it is named after.
    if (mini) return <NavLink item={item} mini />;

    const nested = depth > 0;

    return (
      <div className="space-y-1">
        <button
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className={cn(
            "w-full flex items-center gap-3 rounded-lg px-3 text-sm font-medium transition-all",
            nested ? "py-2 text-[13px]" : "py-2.5",
            holdsCurrent && !open
              ? "bg-primary/10 text-foreground"
              : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          <item.icon className={cn("flex-shrink-0", nested ? "w-4 h-4" : "w-5 h-5")} />
          <span className="flex-1 text-left">{item.label}</span>
          <ChevronRight className={cn("w-4 h-4 transition-transform", open && "rotate-90")} />
        </button>
        {open && (
          <div className="ml-4 pl-3 border-l space-y-1">
            {item.children!.map((c) => (
              c.children?.length
                ? <NavGroup key={c.label} item={c} depth={depth + 1} />
                : <NavLink key={c.path} item={c} nested />
            ))}
          </div>
        )}
      </div>
    );
  };

  const NavSection = ({ title, items, mini = false }:
    { title: string; items: NavItem[]; mini?: boolean }) => (
    <div className="space-y-1">
      {mini
        ? <div className="h-2" />
        : (
          <p className="px-3 py-2 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
            {title}
          </p>
        )}
      {items.map((item) => (
        item.children?.length
          ? <NavGroup key={item.label} item={item} mini={mini} />
          : <NavLink key={item.path} item={item} mini={mini} />
      ))}
    </div>
  );

  const SidebarContent = ({ mini = false }: { mini?: boolean }) => (
    <div className="flex flex-col h-full">
      {/* Logo/Header — bg-gradient-primary is the SFA navbar's own treatment,
          so the two apps read as one product rather than two. */}
      <div className="p-4 border-b bg-gradient-primary text-primary-foreground">
        {/* Collapsed, the rail is only 5rem wide: the mark and the toggle
            cannot sit side by side there, so the row stacks instead of
            pushing the toggle out past the rail's edge where it is
            invisible and unclickable. */}
        <div className={cn("flex gap-3", mini ? "flex-col items-center gap-2" : "items-center")}>
          {/* The distributor's own logo once they upload one; the generic
              mark only while they have not. */}
          {user?.distributors?.logo_url ? (
            <img
              src={user.distributors.logo_url}
              alt={user.distributors.name || 'Logo'}
              className="w-10 h-10 rounded-xl object-contain bg-background border shadow-sm shrink-0"
            />
          ) : (
            <div className="w-10 h-10 rounded-xl bg-white/15 border border-white/20 flex items-center justify-center shadow-lg shrink-0">
              <TrendingUp className="w-5 h-5 text-primary-foreground" />
            </div>
          )}
          {!mini && (
            <div className="flex-1 min-w-0">
              <h2 className="font-bold text-primary-foreground truncate"
                {...fullNameProps(user?.distributors?.name || 'DMS Portal')} />
              <p className="text-xs text-primary-foreground/70 truncate">
                Distributor Management
              </p>
            </div>
          )}
          <Button
            variant="ghost" size="icon"
            onClick={toggleCollapsed}
            className="hidden lg:inline-flex shrink-0 h-9 w-9 rounded-lg bg-white/10 ring-1 ring-white/20 text-primary-foreground hover:bg-white/25 hover:text-primary-foreground focus-visible:ring-2 focus-visible:ring-white/60 transition-colors"
            title={mini ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={mini ? "Expand sidebar" : "Collapse sidebar"}
          >
            {mini ? <PanelLeftOpen className="w-5 h-5" /> : <PanelLeftClose className="w-5 h-5" />}
          </Button>
        </div>
      </div>

      {/* Quick Action */}
      <div className="p-4">
        <Button
          className="w-full shadow-md"
          size={mini ? "icon" : "default"}
          title={mini ? "New Order" : undefined}
          onClick={() => {
            navigate('/distributor-portal/create-primary-order');
            setSidebarOpen(false);
          }}
        >
          <Plus className={cn("w-4 h-4", !mini && "mr-2")} />
          {!mini && "New Order"}
        </Button>
      </div>

      {/* Navigation */}
      <ScrollArea className="flex-1 px-3">
        <div className="space-y-6 pb-6">
          <NavSection title="Main" items={mainNavItems} mini={mini} />
          <Separator />
          <NavSection title="Returns" items={returnsNavItems} mini={mini} />
          <Separator />
          <NavSection title="Support" items={supportNavItems} mini={mini} />
          <Separator />
          <NavSection title="Settings" items={settingsNavItems} mini={mini} />
        </div>
      </ScrollArea>

      {/* User Section */}
      <div className="p-4 border-t bg-muted/30">
        <div className={cn("flex items-center gap-3", mini && "flex-col gap-2")}>
          <Avatar className="w-10 h-10 border-2 border-primary/20">
            <AvatarFallback className="bg-primary/10 text-primary font-semibold">
              {user?.full_name?.charAt(0) || 'D'}
            </AvatarFallback>
          </Avatar>
          {!mini && (
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate">{user?.full_name}</p>
              <p className="text-xs text-muted-foreground capitalize">{user?.role}</p>
            </div>
          )}
          <Button 
            variant="ghost" 
            size="icon" 
            onClick={handleLogout}
            className="text-muted-foreground hover:text-destructive"
          >
            <LogOut className="w-5 h-5" />
          </Button>
        </div>
      </div>
    </div>
  );

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  const isImpersonated = user?.is_impersonated;

  return (
    // The sidebar width is published as a CSS variable because a page's own
    // `position: fixed` bar (the order wizard's footer) resolves against the
    // viewport, not against <main>, and would otherwise run underneath the
    // sidebar -- which is what clipped the Grand Total. Zero below lg, where
    // the sidebar is a sheet rather than a fixed rail.
    <div
      className="min-h-screen bg-gradient-subtle"
      style={{ ['--dms-sidebar-w' as any]: collapsed ? '5rem' : '18rem' }}
    >
      {/* Admin Impersonation Banner */}
      {isImpersonated && (
        <div className="fixed top-0 left-0 right-0 z-[60] bg-amber-500 text-white px-4 py-2 safe-area-top">
          <div className="w-full flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4" />
              <span className="text-sm font-medium">
                Admin Viewing Mode: {user?.full_name}
              </span>
            </div>
            <Button 
              variant="ghost" 
              size="sm" 
              onClick={handleLogout}
              className="h-7 text-white hover:bg-amber-600"
            >
              <X className="w-4 h-4 mr-1" />
              Exit
            </Button>
          </div>
        </div>
      )}

      {/* Desktop Sidebar */}
      <aside className={cn(
        "hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-50 lg:flex lg:flex-col bg-card border-r shadow-sm",
        "transition-[width] duration-200",
        collapsed ? "lg:w-20" : "lg:w-72",
      )}>
        <SidebarContent mini={collapsed} />
      </aside>

      {/* Mobile Header */}
      <header className={cn(
        "lg:hidden fixed top-0 left-0 right-0 z-50 bg-gradient-primary text-primary-foreground shadow-lg",
        isImpersonated ? "mt-10" : "safe-area-top"
      )}>
        <div className="flex items-center justify-between px-4 py-3">
          <div className="flex items-center gap-3">
            <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="text-primary-foreground hover:bg-white/10 hover:text-primary-foreground">
                  <Menu className="w-6 h-6" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="p-0 w-80">
                <SidebarContent />
              </SheetContent>
            </Sheet>
            <div className="flex items-center gap-2">
              {user?.distributors?.logo_url ? (
                <img src={user.distributors.logo_url} alt="" className="w-8 h-8 rounded-lg object-contain bg-background border shrink-0" />
              ) : (
                <div className="w-8 h-8 rounded-lg bg-white/15 border border-white/20 flex items-center justify-center">
                  <TrendingUp className="w-4 h-4 text-primary-foreground" />
                </div>
              )}
              <span className="font-semibold text-primary-foreground truncate max-w-[180px]"
                {...fullNameProps(user?.distributors?.name || 'DMS')} />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="icon" className="relative text-primary-foreground hover:bg-white/10 hover:text-primary-foreground">
              <Bell className="w-5 h-5" />
              <span className="absolute top-1 right-1 w-2 h-2 bg-destructive rounded-full" />
            </Button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className={cn(
        collapsed ? "lg:pl-20 min-h-screen" : "lg:pl-72 min-h-screen",
        "transition-[padding] duration-200",
        isImpersonated ? "pt-[calc(3.5rem+40px)]" : "pt-14 lg:pt-0",
        "pb-safe"
      )}>
        {/* No width cap: collapsing the rail has to hand its 13rem to the
            page, not turn it into a wider empty gutter. */}
        <div className="p-4 lg:p-6 w-full">
          {/* Announcements reach distributors too. The renderer is told which
              app it is in, so a banner sent only to the field sales team never
              appears here. */}
          <AnnouncementBanners portal="distributor_portal" />
          <PerformanceBanners portal="distributor_portal" />
          <Outlet context={{ user, distributorId: user?.distributor_id }} />
        </div>
      </main>
    </div>
  );
};

export default DMSLayout;
