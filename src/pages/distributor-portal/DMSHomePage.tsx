import { useOutletContext } from 'react-router-dom';
import { AdBanner } from '@/components/distributor-portal/AdBanner';
import { QuickActions } from '@/components/distributor-portal/QuickActions';
import { SalesSnapshot } from '@/components/distributor-portal/SalesSnapshot';
import { InventoryWidget } from '@/components/distributor-portal/InventoryWidget';
import { SchemesWidget } from '@/components/distributor-portal/SchemesWidget';
import { AIInsightsWidget } from '@/components/distributor-portal/AIInsightsWidget';
import { TrendsWidget } from '@/components/distributor-portal/TrendsWidget';
import { BusinessPosition } from '@/components/distributor-portal/BusinessPosition';

interface DistributorUser {
  id: string;
  full_name: string;
  role: string;
  distributor_id: string;
  distributors?: { name: string };
}

interface OutletContext {
  user: DistributorUser;
  distributorId: string;
}

const DMSHomePage = () => {
  const { user, distributorId } = useOutletContext<OutletContext>();

  return (
    <div className="space-y-6">
      {/* Welcome Section — the same greeting band the SFA home opens with
          (bg-gradient-hero + the black-to-transparent wash), so a rep moving
          between the two apps lands somewhere that looks like the same
          product. */}
      <div className="relative overflow-hidden rounded-xl bg-gradient-hero text-primary-foreground shadow-md">
        <div className="absolute inset-0 bg-gradient-to-r from-black/10 to-transparent" />
        <div className="relative p-5">
          <h1 className="text-2xl font-bold">
            Welcome back, {user?.full_name?.split(' ')[0] || 'Partner'}!
          </h1>
          <p className="text-primary-foreground/80 text-sm mt-0.5">
            Here's what's happening with your business today.
          </p>
        </div>
      </div>

      {/* Where the business stands, before anything else on the page. Two
          month-to-date tiles were the first thing a distributor saw while 66
          lakh sat uncollected and over 60 days old. */}
      <div>
        <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">
          Your position
        </h2>
        <BusinessPosition distributorId={distributorId} />
      </div>

      {/* Ad Banner */}
      <AdBanner />

      {/* Quick Actions */}
      <div>
        <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">
          Quick Actions
        </h2>
        <QuickActions />
      </div>

      {/* Sales Snapshot */}
      <div>
        <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">
          This month
        </h2>
        <SalesSnapshot distributorId={distributorId} />
      </div>

      {/* Grid Layout for Widgets */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left Column */}
        <div className="space-y-6">
          {/* AI Insights */}
          <AIInsightsWidget distributorId={distributorId} />
          
          {/* Schemes */}
          <SchemesWidget />
        </div>

        {/* Right Column */}
        <div className="space-y-6">
          {/* Inventory */}
          <InventoryWidget distributorId={distributorId} />
          
          {/* Trends */}
          <TrendsWidget distributorId={distributorId} />
        </div>
      </div>
    </div>
  );
};

export default DMSHomePage;
