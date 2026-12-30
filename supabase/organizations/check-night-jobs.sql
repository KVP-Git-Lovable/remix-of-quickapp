-- CHECK: THE TIMER JOBS OF THE LAST 24 HOURS. Changes nothing.
-- Run it before step 1 and the morning after. A job that failed before may still fail; a job that starts failing is a reason to stop.
select j.jobname, count(d.runid) as runs, count(*) filter (where d.status = 'failed') as failed,
  left(max(d.return_message) filter (where d.status = 'failed'), 150) as message
from cron.job j left join cron.job_run_details d on d.jobid = j.jobid and d.start_time > now() - interval '24 hours'
group by j.jobname order by failed desc, j.jobname;
