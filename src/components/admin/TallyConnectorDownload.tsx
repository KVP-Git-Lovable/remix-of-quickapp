import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Capacitor } from '@capacitor/core';
import { Download, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { DOWNLOAD_LINK_SECONDS, INSTALLER_BUCKET, latestInstaller, saveFromLink, sizeText } from '@/lib/tallyConnectorDownload';

/** The newest installer in the bucket. The storage shows its files to system administrators only; everyone else gets none. */
function useLatestInstaller(enabled: boolean) {
  return useQuery({
    queryKey: ['tally-connector-installer'],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from(INSTALLER_BUCKET).list('', { limit: 1000 });
      if (error) throw error;
      return latestInstaller(data ?? []);
    },
  });
}

/** Download of the Windows connector, in the setup card of both versions of the Tally Connector page. */
export function TallyConnectorDownload() {
  // The connector runs on Windows. The phone app cannot save an installer, so it only says where to get it.
  const inPhoneApp = Capacitor.isNativePlatform();
  const { data: installer, isLoading, isError } = useLatestInstaller(!inPhoneApp);
  const [starting, setStarting] = useState(false);

  const download = async () => {
    if (!installer || starting) return;
    setStarting(true);
    try {
      // The link is made at the click, so it is never an expired one from a page that stayed open.
      const { data, error } = await supabase.storage
        .from(INSTALLER_BUCKET)
        .createSignedUrl(installer.name, DOWNLOAD_LINK_SECONDS, { download: installer.name });
      if (error || !data?.signedUrl) throw error ?? new Error('No download link');
      saveFromLink(data.signedUrl, installer.name);
      toast.success('The download has started. Open the file from your downloads when it is complete.');
    } catch {
      toast.error('The download could not be started. Please try again.');
    } finally {
      setStarting(false);
    }
  };

  const size = installer ? sizeText(installer.bytes) : '';
  let status: string;
  if (inPhoneApp) status = 'Open QuickApp in a browser on the Windows computer that has TallyPrime to download the connector.';
  else if (isLoading) status = 'Looking for the latest version…';
  else if (isError) status = 'The installer could not be looked up. Refresh the page to try again.';
  else if (installer) status = `Version ${installer.version}${size ? ` · ${size}` : ''}`;
  else status = 'No installer is available to you here. It is offered to system administrators once one has been uploaded.';

  return (
    <div className="rounded-xl border p-3 space-y-3">
      <div>
        <div className="font-medium">QuickApp Tally Connector for Windows</div>
        <div className="text-xs text-muted-foreground">{status}</div>
      </div>
      {installer && !inPhoneApp && (
        <>
          <Button className="w-full" onClick={download} disabled={starting}>
            {starting ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Download className="h-4 w-4 mr-2" />}
            Download connector
          </Button>
          <p className="text-xs text-muted-foreground">
            Run the downloaded file on the computer that has TallyPrime. The installer is not signed yet, so your browser may ask
            whether to keep the file, and Windows may show “Windows protected your PC”: choose More info, then Run anyway.
          </p>
        </>
      )}
    </div>
  );
}
