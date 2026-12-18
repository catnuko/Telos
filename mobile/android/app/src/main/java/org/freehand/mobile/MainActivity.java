package org.freehand.mobile;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.net.Uri;

public final class MainActivity extends Activity {
    private static final String DEFAULT_URL = "http://127.0.0.1:8765/?token=";
    private static final int BACKGROUND = Color.rgb(20, 22, 25);
    private static final int SURFACE = Color.rgb(34, 38, 44);
    private static final int BORDER = Color.rgb(60, 66, 74);
    private LinearLayout root;
    private EditText address;
    private WebView webView;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        // Android 15 and later do not resize the window for the keyboard: the app is given the keyboard's insets
        // instead, and the page is laid out around them.
        getWindow().setSoftInputMode(Build.VERSION.SDK_INT >= 35
                ? WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
                : WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        clearStoredWebData();
        showConnectForm(DEFAULT_URL, null);
    }

    private void showConnectForm(String initial, String error) {
        if (webView != null) {
            clearWebViewData();
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20), dp(24), dp(20), dp(20));
        root.setBackgroundColor(BACKGROUND);

        TextView title = new TextView(this);
        title.setText("Connect to Freehand");
        title.setTextSize(24);
        title.setTextColor(Color.WHITE);
        root.addView(title, matchWrap());

        TextView hint = new TextView(this);
        hint.setText("Run `freehand web --port 8765` on this computer, then paste its full URL here. The token is not saved.");
        hint.setTextColor(Color.LTGRAY);
        hint.setPadding(0, dp(12), 0, dp(16));
        root.addView(hint, matchWrap());

        address = new EditText(this);
        address.setSingleLine(false);
        address.setMinLines(2);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setHint("http://127.0.0.1:8765/?token=...");
        address.setTextColor(Color.WHITE);
        address.setHintTextColor(Color.GRAY);
        address.setText(initial);
        address.setBackground(field());
        root.addView(address, matchWrap());

        if (error != null) {
            TextView message = new TextView(this);
            message.setText(error);
            message.setTextColor(Color.rgb(255, 120, 120));
            message.setPadding(0, dp(8), 0, dp(8));
            root.addView(message, matchWrap());
        }

        Button connect = new Button(this);
        connect.setText("Connect");
        connect.setAllCaps(false);
        connect.setTextColor(Color.WHITE);
        connect.setTextSize(16);
        connect.setMinHeight(dp(48));
        connect.setBackgroundTintList(ColorStateList.valueOf(SURFACE));
        connect.setOnClickListener(view -> connect());
        root.addView(connect, matchWrap());

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BACKGROUND);
        scroll.addView(root, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));
        setContentView(insetFrame(scroll));
    }

    private void connect() {
        String raw = address.getText().toString().trim();
        Uri uri = Uri.parse(raw);
        String host = uri.getHost();
        String path = uri.getPath();
        boolean rootPath = path == null || path.isEmpty() || "/".equals(path);
        boolean valid = "http".equals(uri.getScheme())
                && ("127.0.0.1".equals(host) || "localhost".equalsIgnoreCase(host))
                && rootPath
                && uri.getQueryParameter("token") != null
                && !uri.getQueryParameter("token").isEmpty()
                && uri.getUserInfo() == null;
        if (!valid) {
            showConnectForm(raw, "Enter the full local Freehand URL, including its access token.");
            return;
        }
        showWebView(raw);
    }

    private void showWebView(String url) {
        webView = new WebView(this);
        webView.setBackgroundColor(BACKGROUND);
        webView.getSettings().setJavaScriptEnabled(true);
        webView.getSettings().setDomStorageEnabled(true);
        webView.getSettings().setAllowFileAccess(false);
        webView.getSettings().setAllowContentAccess(false);
        webView.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // the page sizes itself in pixels: the system's font scale must not resize it under the person's hands
        webView.getSettings().setTextZoom(100);
        webView.getSettings().setBuiltInZoomControls(false);
        webView.getSettings().setDisplayZoomControls(false);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri destination = request.getUrl();
                String host = destination.getHost();
                boolean local = "http".equals(destination.getScheme())
                        && ("127.0.0.1".equals(host) || "localhost".equalsIgnoreCase(host));
                if (!local) {
                    runOnUiThread(() -> Toast.makeText(MainActivity.this,
                            "Only the local Freehand server is allowed.", Toast.LENGTH_SHORT).show());
                }
                return !local;
            }
        });
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setBackgroundColor(BACKGROUND);
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(8), dp(4), dp(8), dp(4));
        Button disconnect = new Button(this);
        disconnect.setText("Disconnect");
        disconnect.setAllCaps(false);
        disconnect.setTextColor(Color.WHITE);
        disconnect.setTextSize(13);
        disconnect.setMinHeight(dp(36));
        disconnect.setPadding(dp(12), 0, dp(12), 0);
        disconnect.setBackgroundTintList(ColorStateList.valueOf(SURFACE));
        disconnect.setOnClickListener(view -> showConnectForm(DEFAULT_URL, null));
        bar.addView(disconnect, wrapWrap());
        page.addView(bar, matchWrap());
        page.addView(webView, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(insetFrame(page));
        webView.loadUrl(url);
    }

    /** The page is given the room the system bars and the keyboard take, so nothing of it is hidden. */
    @SuppressWarnings("deprecation")   // the insets of the older platforms are read the old way
    private FrameLayout insetFrame(View content) {
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(BACKGROUND);
        frame.addView(content, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        frame.setOnApplyWindowInsetsListener((view, insets) -> {
            int top, bottom, left, right;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
                android.graphics.Insets keyboard = insets.getInsets(WindowInsets.Type.ime());
                top = bars.top;
                left = bars.left;
                right = bars.right;
                bottom = Math.max(bars.bottom, keyboard.bottom);
            } else {
                top = insets.getSystemWindowInsetTop();
                left = insets.getSystemWindowInsetLeft();
                right = insets.getSystemWindowInsetRight();
                bottom = insets.getSystemWindowInsetBottom();
            }
            view.setPadding(left, top, right, bottom);
            return insets;
        });
        frame.setFitsSystemWindows(false);
        frame.requestApplyInsets();
        return frame;
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else if (webView != null) {
            showConnectForm(DEFAULT_URL, null);
        } else {
            super.onBackPressed();
        }
    }

    private void clearWebViewData() {
        webView.evaluateJavascript("localStorage.clear(); sessionStorage.clear();", null);
        webView.clearCache(true);
        webView.clearHistory();
        webView.clearFormData();
        clearStoredWebData();
    }

    private void clearStoredWebData() {
        CookieManager.getInstance().removeAllCookies(null);
        WebStorage.getInstance().deleteAllData();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            clearWebViewData();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private GradientDrawable field() {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(SURFACE);
        shape.setCornerRadius(dp(10));
        shape.setStroke(dp(1), BORDER);
        return shape;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private LinearLayout.LayoutParams matchWrap() {
        return new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
    }

    private LinearLayout.LayoutParams wrapWrap() {
        return new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
    }
}
