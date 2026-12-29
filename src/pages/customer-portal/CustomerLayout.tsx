import { useEffect, useState } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { Home, Gift, Sparkles, ClipboardList, BarChart3, Tag } from 'lucide-react';
import { AnnouncementBanners } from '@/components/notifications/AnnouncementBanners';
import { PerformanceBanners } from '@/components/notifications/PerformanceBanners';
import { useCustomerPortalAuth } from '@/hooks/useCustomerPortalAuth';
import { useQuery } from '@tanstack/react-query';
import { customerPortalSupabase } from '@/integrations/supabase/portal-client';
import { askPortalShop } from '@/lib/portalShop';
import { CustomerPortalHeader } from '@/components/customer-portal/CustomerPortalHeader';
import { toast } from 'sonner';

const navItems = [
  { path: '/customer-portal/home', icon: Home, label: 'Home' },
  { path: '/customer-portal/schemes', icon: Gift, label: 'Schemes' },
  { path: '/customer-portal/catalog', icon: Sparkles, label: 'AI Shop', isCenter: true },
  { path: '/customer-portal/prices', icon: Tag, label: 'My Prices' },
  { path: '/customer-portal/orders', icon: ClipboardList, label: 'Orders' },
  { path: '/customer-portal/reports', icon: BarChart3, label: 'Reports' },
];

const CustomerLayout = () => {
  const { retailer, loading, logout } = useCustomerPortalAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [language, setLanguage] = useState('en');

  useEffect(() => {
    if (!loading && !retailer) {
      navigate('/customer-portal/login');
    }
  }, [loading, retailer, navigate]);

  // The pass ends when staff switch the portal off, when the shop's number changes, and after 30 days.
  const { data: stillIn = true } = useQuery({
    queryKey: ['customer-portal-pass', retailer?.id],
    queryFn: async () => !!(await askPortalShop()),
    enabled: !!retailer?.id,
    refetchInterval: 60000,
    gcTime: 0,
  });
  useEffect(() => {
    if (stillIn || !retailer) return;
    toast.error('Please log in again.');
    logout();
  }, [stillIn, retailer, logout]);

  const { data: cartCount = 0 } = useQuery({
    queryKey: ['customer-cart-count', retailer?.id],
    queryFn: async () => {
      if (!retailer?.id) return 0;
      const { count, error } = await customerPortalSupabase
        .from('customer_portal_cart')
        .select('id', { count: 'exact', head: true })
        .eq('retailer_id', retailer.id);

      if (error) {
        console.error('Failed to load customer cart count:', error);
        return 0;
      }

      return count || 0;
    },
    enabled: !!retailer?.id,
    refetchInterval: 10000,
  });

  // Active schemes count for badge
  const { data: activeSchemeCount = 0 } = useQuery({
    queryKey: ['customer-active-scheme-count'],
    queryFn: async () => {
      const today = new Date().toISOString().split('T')[0];
      const { count } = await customerPortalSupabase
        .from('product_schemes')
        .select('*', { count: 'exact', head: true })
        .eq('is_active', true)
        .eq('show_in_portal', true)
        .or(`end_date.is.null,end_date.gte.${today}`);
      return count || 0;
    },
    staleTime: 60000,
  });

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="animate-pulse text-muted-foreground">Loading...</div>
      </div>
    );
  }

  if (!retailer) return null;

  return (
    <div className="min-h-screen bg-muted/50 pb-20">
      {retailer.view_only && (
        <p className="bg-amber-100 px-4 py-2 text-center text-xs font-medium text-amber-900">
          You opened this portal as staff. You can look, but not order or change anything.
        </p>
      )}
      <CustomerPortalHeader
        retailerName={retailer.name}
        retailerId={retailer.id}
        cartCount={cartCount}
        onLogout={logout}
        language={language}
        onLanguageChange={setLanguage}
      />
      {/* A shop is no user of the app, so the renderer is told who
          the reader is from the session the portal already holds. */}
      <AnnouncementBanners
        portal="customer_portal"
        reader={{
          retailerId: retailer.id,
          beatCode: retailer.beat_id,
          territoryId: retailer.territory_id,
          distributorId: retailer.distributor_id,
        }}
      />
      <PerformanceBanners
        portal="customer_portal"
        reader={{
          retailerId: retailer.id,
          beatCode: retailer.beat_id,
          territoryId: retailer.territory_id,
          distributorId: retailer.distributor_id,
        }}
      />
      <Outlet context={{ retailer, cartCount }} />

      {/* Bottom Navigation */}
      <nav className="fixed bottom-0 left-0 right-0 bg-card border-t border-border z-50 safe-area-bottom">
        <div className="flex justify-around items-end h-16 max-w-lg mx-auto relative">
          {navItems.map((item) => {
            const isActive = location.pathname === item.path;
            const Icon = item.icon;
            const isSchemes = item.label === 'Schemes';
            const isCenter = item.isCenter;

            if (isCenter) {
              return (
                <button
                  key={item.path}
                  onClick={() => navigate(item.path)}
                  className="flex flex-col items-center justify-center flex-1 -mt-5 relative"
                >
                  <div
                    className={`h-14 w-14 rounded-full flex items-center justify-center shadow-lg transition-all ${
                      isActive
                        ? 'bg-gradient-to-br from-primary to-primary/80 text-primary-foreground shadow-primary/30 scale-110'
                        : 'bg-gradient-to-br from-primary/90 to-primary/70 text-primary-foreground shadow-primary/20'
                    }`}
                  >
                    <Icon size={24} strokeWidth={2} />
                  </div>
                  <span className={`text-[9px] mt-1 ${isActive ? 'font-bold text-primary' : 'font-medium text-muted-foreground'}`}>
                    {item.label}
                  </span>
                </button>
              );
            }

            return (
              <button
                key={item.path}
                onClick={() => navigate(item.path)}
                className={`flex flex-col items-center justify-center gap-0.5 flex-1 py-2 transition-colors relative ${
                  isActive ? 'text-primary' : 'text-muted-foreground'
                }`}
              >
                <div className="relative">
                  <Icon size={22} strokeWidth={isActive ? 2.5 : 1.8} />
                  {isSchemes && activeSchemeCount > 0 && (
                    <span className="absolute -top-1.5 -right-2.5 bg-amber-500 text-white text-[8px] font-bold rounded-full h-3.5 min-w-[14px] flex items-center justify-center px-0.5">
                      {activeSchemeCount > 9 ? '9+' : activeSchemeCount}
                    </span>
                  )}
                </div>
                <span className={`text-[10px] ${isActive ? 'font-semibold' : 'font-medium'}`}>
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};

export default CustomerLayout;
