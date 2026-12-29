import { useState, useEffect } from "react";
import { format, parseISO } from "date-fns";
import { useNavigate } from "react-router-dom";
import { useProfilePermissions } from "@/hooks/useProfilePermissions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Loader2, Settings, FileText, Clock, RefreshCw, Play, CalendarClock, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CompetencyHeader } from "@/components/competency/CompetencyHeader";
import { type CompetencyTemplate, useCompetencyRun, useRunMonthlyCompetency, defaultCompetencyMonth, canCalculateCompetencyMonth } from "@/hooks/useCompetencyScores";

export default function CompetencyAdmin() {
  const navigate = useNavigate();
  const { hasModuleAccess, isLoading: permLoading } = useProfilePermissions();
  const queryClient = useQueryClient();
  const [companyName, setCompanyName] = useState("SalesCoach AI");
  const lastMonth = defaultCompetencyMonth();
  const canRecalculate = canCalculateCompetencyMonth(lastMonth);
  const { data: run } = useCompetencyRun(lastMonth);
  const runMonthly = useRunMonthlyCompetency();
  const [activeTab, setActiveTab] = useState("templates");

  // Fetch company name
  useEffect(() => {
    const fetchCompany = async () => {
      try {
        const { data } = await supabase.from('companies').select('name').limit(1).single();
        if (data?.name) setCompanyName(data.name);
      } catch (e) { /* use default */ }
    };
    fetchCompany();
  }, []);

  // Fetch templates
  const { data: templates, isLoading: templatesLoading } = useQuery({
    queryKey: ['competency-templates-admin'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('competency_templates')
        .select('*')
        .order('role_type')
        .order('sort_order');
      if (error) throw error;
      return data as CompetencyTemplate[];
    },
  });

  // Fetch recent calculations
  const { data: recentCalculations, isLoading: calculationsLoading } = useQuery({
    queryKey: ['recent-calculations'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('user_monthly_scorecards')
        .select(`
          id,
          user_id,
          month_year,
          overall_score,
          performance_band,
          updated_at,
          profiles:user_id(full_name)
        `)
        .order('updated_at', { ascending: false })
        .limit(20);
      if (error) throw error;
      return data || [];
    },
  });

  const handleToggleTemplate = async (templateId: string, currentActive: boolean) => {
    try {
      const { error } = await supabase
        .from('competency_templates')
        .update({ is_active: !currentActive })
        .eq('id', templateId);
      
      if (error) throw error;
      toast.success(`Template ${currentActive ? 'disabled' : 'enabled'}`);
      queryClient.invalidateQueries({ queryKey: ['competency-templates-admin'] });
    } catch (error: any) {
      toast.error(error.message || "Failed to update template");
    }
  };

  const handleRecalculateAll = async () => {
    try {
      const res: any = await runMonthly.mutateAsync();
      if (res?.skipped === 'already_running') toast.info("A calculation is already running. Try again in a few minutes.");
      else if (res?.remaining > 0) toast.success(`Processed ${res.processed} people; the rest will finish automatically within the hour.`);
      else toast.success(`Scores recalculated for ${res?.processed ?? 0} people${res?.failed ? ` (${res.failed} failed)` : ''}`);
    } catch (error: any) {
      toast.error(error.message || "Failed to recalculate scores");
    }
  };

  if (!hasModuleAccess('admin_competency_') && !permLoading) {
    return (
      <div className="min-h-screen bg-background">
        <CompetencyHeader
          title="Competency Admin"
          subtitle="Manage competency settings"
          companyName={companyName}
          onBack={() => navigate(-1)}
        />
        <div className="flex items-center justify-center py-24">
          <div className="text-center">
            <Settings className="h-16 w-16 mx-auto text-muted-foreground/50 mb-4" />
            <h2 className="text-xl font-semibold mb-2">Admin Access Required</h2>
            <p className="text-muted-foreground">You need admin privileges to access this page.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <CompetencyHeader
        title="Competency Admin"
        subtitle="Configure and manage competency scoring"
        companyName={companyName}
        onBack={() => navigate(-1)}
      />

      <div className="p-4 space-y-6 pb-24">
        {/* Quick Actions */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Play className="h-5 w-5" />
              Quick Actions
            </CardTitle>
            <CardDescription>Run calculations and maintenance tasks</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="rounded-lg border p-3 text-sm space-y-1">
              <div className="flex items-center gap-2 font-medium">
                <CalendarClock className="h-4 w-4" />
                {format(parseISO(lastMonth), 'MMMM yyyy')} scores
              </div>
              {run ? (
                <p className="text-muted-foreground">
                  {run.status === 'completed' ? 'Completed' : run.status === 'running' ? 'In progress' : 'Stopped with an error'}
                  {' · '}{run.processed_user_ids?.length ?? 0} of {run.total_users} people
                  {run.finished_at ? ` · ${new Date(run.finished_at).toLocaleString()}` : ''}
                </p>
              ) : (
                <p className="text-muted-foreground">Not calculated yet.</p>
              )}
              {!!run?.failed_users?.length && (
                <p className="text-destructive text-xs flex items-center gap-1">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {run.failed_users.length} could not be calculated: {run.failed_users[0]?.error}
                </p>
              )}
            </div>
            {canRecalculate && (
              <Button onClick={handleRecalculateAll} disabled={runMonthly.isPending} className="w-full">
                {runMonthly.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-2" />}
                Recalculate All Users ({format(parseISO(lastMonth), 'MMMM')})
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              Scores are calculated automatically on the 1st of every month for the month that just ended.
              Recalculating is only possible on the 1st.
            </p>
          </CardContent>
        </Card>

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="templates">Templates</TabsTrigger>
            <TabsTrigger value="calculations">Recent Calculations</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>

          {/* Templates Tab */}
          <TabsContent value="templates" className="mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <FileText className="h-5 w-5" />
                  Competency Templates
                </CardTitle>
                <CardDescription>Configure competency definitions and weights</CardDescription>
              </CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                {templatesLoading ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Competency</TableHead>
                        <TableHead>Role</TableHead>
                        <TableHead>Category</TableHead>
                        <TableHead className="text-center">Weight</TableHead>
                        <TableHead className="text-center">Active</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(templates || []).map((template) => (
                        <TableRow key={template.id}>
                          <TableCell>
                            <div>
                              <div className="font-medium">{template.competency_name}</div>
                              <div className="text-xs text-muted-foreground">{template.competency_code}</div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="text-xs">
                              {template.role_type.replace('_', ' ')}
                            </Badge>
                          </TableCell>
                          <TableCell className="capitalize">{template.category}</TableCell>
                          <TableCell className="text-center">{template.weightage}%</TableCell>
                          <TableCell className="text-center">
                            <Switch
                              checked={template.is_active}
                              onCheckedChange={() => handleToggleTemplate(template.id, template.is_active)}
                            />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Recent Calculations Tab */}
          <TabsContent value="calculations" className="mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Clock className="h-5 w-5" />
                  Recent Calculations
                </CardTitle>
                <CardDescription>Latest competency score calculations</CardDescription>
              </CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                {calculationsLoading ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>User</TableHead>
                        <TableHead>Month</TableHead>
                        <TableHead className="text-center">Score</TableHead>
                        <TableHead>Band</TableHead>
                        <TableHead>Calculated</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(recentCalculations || []).map((calc: any) => (
                        <TableRow key={calc.id}>
                          <TableCell className="font-medium">
                            {calc.profiles?.full_name || 'Unknown'}
                          </TableCell>
                          <TableCell>{calc.month_year}</TableCell>
                          <TableCell className="text-center font-bold">
                            {Math.round(calc.overall_score)}%
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="capitalize text-xs">
                              {calc.performance_band?.replace('_', ' ')}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {new Date(calc.updated_at).toLocaleString()}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Settings Tab */}
          <TabsContent value="settings" className="mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Settings className="h-5 w-5" />
                  Calculation Settings
                </CardTitle>
                <CardDescription>Configure scoring thresholds and automation</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 text-sm">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border p-3"><div className="font-medium">Exceptional</div><div className="text-muted-foreground">85% and above</div></div>
                  <div className="rounded-lg border p-3"><div className="font-medium">Strong</div><div className="text-muted-foreground">70% – 84%</div></div>
                  <div className="rounded-lg border p-3"><div className="font-medium">Developing</div><div className="text-muted-foreground">55% – 69%</div></div>
                  <div className="rounded-lg border p-3"><div className="font-medium">Needs improvement</div><div className="text-muted-foreground">Below 55%</div></div>
                </div>
                <div className="rounded-lg border p-3 space-y-1">
                  <div className="font-medium">Schedule</div>
                  <p className="text-muted-foreground">
                    Runs automatically on the 1st of every month (India time) for the month that just ended.
                    If there are many people it continues hourly that day until everyone is done.
                  </p>
                </div>
                <div className="rounded-lg border p-3 space-y-1">
                  <div className="font-medium">Who gets scored</div>
                  <p className="text-muted-foreground">
                    Active users with field activity in the month. People with team members are scored on the manager competencies.
                    Competencies without any data that month are left out of the overall score instead of counting as 50%.
                  </p>
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
