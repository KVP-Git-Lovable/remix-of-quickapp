import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  endPortalSession, restorePortalSession, savePortalSession, type CustomerPortalUser,
} from '@/lib/portalShop';

export type { CustomerPortalUser };

export const useCustomerPortalAuth = () => {
  const [retailer, setRetailer] = useState<CustomerPortalUser | null>(null);
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();

  useEffect(() => {
    // Before the screens below load anything: they wait for the shop.
    setRetailer(restorePortalSession());
    setLoading(false);
  }, []);

  const login = useCallback((pass: string, user: CustomerPortalUser) => {
    savePortalSession(pass, user);
    setRetailer(user);
  }, []);

  const logout = useCallback(() => {
    endPortalSession();
    setRetailer(null);
    navigate('/customer-portal/login');
  }, [navigate]);

  return { retailer, loading, login, logout };
};
