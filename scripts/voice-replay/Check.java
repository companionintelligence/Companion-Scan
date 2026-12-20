package computer.ci.scan.readbacktest;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import com.companionintelligence.scan.quest.scene.SceneReadback;
import kotlin.Unit;

/** Permission-free guest. Only the production reader and fixed example text run here. */
public final class Check extends Activity {
    private final Handler main = new Handler(Looper.getMainLooper());
    private SceneReadback reader;
    private long run;
    private boolean secondStarted;

    private void event(String value) {
        Log.i("ScanVoiceProof", run + " " + value);
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        run = getIntent().getLongExtra("run", 0);
        reader = new SceneReadback(this);
        reader.read("There are two chair sightings. One needs another view. " +
                "Compare the matches and check each label from another angle.", () -> {
            event("first-start");
            main.postDelayed(this::interrupt, 350);
            return Unit.INSTANCE;
        }, ok -> {
            event("fail-first-callback-" + ok);
            finish();
            return Unit.INSTANCE;
        });
    }

    private void interrupt() {
        reader.stop();
        event("stop");
        reader.read("Check both ends of the wall.", () -> {
            secondStarted = true;
            event("second-start");
            return Unit.INSTANCE;
        }, ok -> {
            event(ok && secondStarted ? "complete" : "fail-restart");
            finish();
            return Unit.INSTANCE;
        });
    }

    @Override protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        reader.stop();
        super.onDestroy();
    }
}
