package android.app.job;

public abstract class JobService {
    public volatile int finished;
    public abstract boolean onStartJob(JobParameters params);
    public abstract boolean onStopJob(JobParameters params);
    public void jobFinished(JobParameters params, boolean again) { finished++; }
}
