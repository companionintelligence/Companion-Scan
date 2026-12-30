package android.app.job;

/** Host-only API double. A stop parcel is a new object, even for the same dispatch. */
public final class JobParameters {
    final int job;
    final long dispatch, expires;
    public JobParameters(int job, long dispatch, long expires) {
        this.job = job;
        this.dispatch = dispatch;
        this.expires = expires;
    }
    public int getJobId() { return job; }
    public JobParameters getExtras() { return this; }
    public long getLong(String key) { return key.equals("dispatch") ? dispatch : expires; }
}
