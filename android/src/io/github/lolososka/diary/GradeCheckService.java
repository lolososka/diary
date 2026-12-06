package io.github.lolososka.diary;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.util.Log;

/** Runs the periodic MMIS check off the main thread. */
public final class GradeCheckService extends JobService {
    private volatile Thread worker;

    @Override public boolean onStartJob(JobParameters params) {
        Thread thread = new Thread(() -> {
            try {
                GradeNotifier.check(getApplicationContext());
            } catch (RuntimeException error) {
                Log.w("DiaryNotify", "Check failed: " + error.getClass().getSimpleName());
            } finally {
                worker = null;
                jobFinished(params, false);
            }
        }, "diary-check");
        worker = thread;
        thread.start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        Thread thread = worker;
        if (thread != null) thread.interrupt();
        // The next period runs the check again.
        return false;
    }
}
