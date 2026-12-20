package com.bendyline.docblocks.mobile;

import android.app.Activity;
import android.os.SystemClock;
import android.util.Log;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import com.getcapacitor.WebViewListener;
import java.util.ArrayDeque;

/**
 * Brings the editor back when Android ends the WebView's renderer.
 *
 * The system kills a renderer for memory while the app is in use, and a large
 * document with proofing on holds hundreds of MB in it. Capacitor leaves the
 * event unhandled, and Android then ends the whole app. Rebuilding the activity
 * instead loads a fresh WebView, and the shell restores unsaved typing from its
 * recovery journal, as it does after any reload. (iOS needs nothing: Capacitor
 * reloads a WebView whose content process ended.)
 *
 * A renderer that keeps dying is left to Android's default after two rebuilds
 * a minute, so a broken page cannot loop forever.
 */
final class RenderProcessRecovery extends WebViewListener {
    private static final String TAG = "DocBlocks";
    private static final int REBUILDS = 2;
    private static final long WINDOW_MS = 60_000;
    /** Survives the rebuilds it causes: the activity, and this listener, are new each time. */
    private static final ArrayDeque<Long> recent = new ArrayDeque<>();

    private final Activity activity;

    RenderProcessRecovery(Activity activity) { this.activity = activity; }

    @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        long now = SystemClock.elapsedRealtime();
        synchronized (recent) {
            while (!recent.isEmpty() && now - recent.peekFirst() >= WINDOW_MS) recent.removeFirst();
            if (recent.size() >= REBUILDS) {
                Log.e(TAG, "WebView renderer ended again (crashed=" + detail.didCrash() + "); not rebuilding");
                return false;
            }
            recent.addLast(now);
        }
        Log.w(TAG, "WebView renderer ended (crashed=" + detail.didCrash() + "); rebuilding the editor");
        // A WebView whose renderer is gone can never be used again: take it out and free it.
        ViewGroup parent = (ViewGroup) view.getParent();
        if (parent != null) parent.removeView(view);
        view.destroy();
        activity.recreate();
        return true;
    }
}
