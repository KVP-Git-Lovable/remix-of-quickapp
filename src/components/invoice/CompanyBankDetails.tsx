import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

/** The organization's own bank account, from Company Profile, for cheque and NEFT payments. */
export function CompanyBankDetails() {
  const { data, isPending } = useQuery({
    queryKey: ['company-bank-details'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('companies')
        .select('name, bank_name, account_holder_name, bank_account, ifsc')
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  if (isPending) {
    return <p className="text-xs text-muted-foreground">{navigator.onLine ? 'Loading bank details' : 'Bank details need an internet connection.'}</p>;
  }
  if (!data?.bank_account) {
    return <p className="text-xs text-muted-foreground">Bank details are not filled in yet. An administrator can add them in Company Profile.</p>;
  }
  return (
    <div className="text-xs text-muted-foreground space-y-0.5">
      <p><span className="font-medium">Bank Name:</span> {data.bank_name}</p>
      <p><span className="font-medium">Account Name:</span> {data.account_holder_name || data.name}</p>
      <p><span className="font-medium">Account Number:</span> {data.bank_account}</p>
      <p><span className="font-medium">IFSC Code:</span> {data.ifsc}</p>
    </div>
  );
}
