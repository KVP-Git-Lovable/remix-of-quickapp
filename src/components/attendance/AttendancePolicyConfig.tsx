import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ShieldAlert } from 'lucide-react';
import { ProcessGatesTab } from '@/components/features/admin/ProcessGatesTab';
import LeavePolicyConfig from './LeavePolicyConfig';
import RegularizationPolicyConfig from './RegularizationPolicyConfig';
import AutoEndDayPolicyConfig from './AutoEndDayPolicyConfig';

const AttendancePolicyConfig = () => {
  return (
    <div className="space-y-6">
      {/*
        The rule that attendance must be marked before an order is a rule ABOUT
        attendance, so it belongs on the attendance policy screen -- that is
        where somebody asking "what is attendance blocking?" will look.

        It is the same table, resolver and editor the general Process Gates tab
        uses, filtered to the rules built on attendance, rather than a second
        copy of the setting. There is nothing here to keep in step.
      */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-muted-foreground" />
            Where attendance blocks other work
          </CardTitle>
          <CardDescription>
            Which actions a rep cannot take until they have marked attendance.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ProcessGatesTab requirements={['attendance_marked']} />
        </CardContent>
      </Card>

      <AutoEndDayPolicyConfig />
      <LeavePolicyConfig />
      <RegularizationPolicyConfig />
    </div>
  );
};

export default AttendancePolicyConfig;
