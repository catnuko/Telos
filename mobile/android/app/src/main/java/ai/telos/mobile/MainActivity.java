package ai.telos.mobile;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

public final class MainActivity extends Activity {
    private static final String PREFS = "telos_mobile";
    private static final String KEY_SERVER_URL = "server_url";
    private static final String DEFAULT_URL = "http://localhost:8787";
    private static final String EMULATOR_HOST_URL = "http://10.0.2.2:8787";
    private static final int BACKGROUND = Color.rgb(11, 14, 19);
    private static final int SURFACE = Color.rgb(24, 29, 38);
    private static final int ACCENT = Color.rgb(224, 164, 88);
    private static final int BORDER = Color.rgb(52, 60, 72);

    private EditText address;
    private WebView webView;
    private Uri activeOrigin;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        // Android 15+ 不再自动缩放窗口避让键盘，需要手动接收 IME insets 调整内边距。
        getWindow().setSoftInputMode(Build.VERSION.SDK_INT >= 35
                ? WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
                : WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        String saved = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_SERVER_URL, DEFAULT_URL);
        showConnectForm(saved, null);
    }

    private void showConnectForm(String initial, String error) {
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        activeOrigin = null;

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20), dp(28), dp(20), dp(20));
        root.setBackgroundColor(BACKGROUND);

        TextView title = new TextView(this);
        title.setText("连接到 Telos");
        title.setTextSize(24);
        title.setTextColor(Color.WHITE);
        root.addView(title, matchWrap());

        TextView hint = new TextView(this);
        hint.setText("在电脑上运行 Telos 桌面端或 `pnpm start`（默认 8787 端口）。\n"
                + "• 模拟器推荐先执行 `adb reverse tcp:8787 tcp:8787`，直接连 localhost:8787\n"
                + "• 真机远程访问建议使用自托管 HTTPS 域名（如 Tailscale / Caddy）");
        hint.setTextColor(Color.rgb(165, 175, 189));
        hint.setLineSpacing(dp(3), 1f);
        hint.setPadding(0, dp(12), 0, dp(16));
        root.addView(hint, matchWrap());

        address = new EditText(this);
        address.setSingleLine(false);
        address.setMinLines(2);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setHint(DEFAULT_URL);
        address.setTextColor(Color.WHITE);
        address.setHintTextColor(Color.GRAY);
        address.setPadding(dp(12), dp(10), dp(12), dp(10));
        address.setText(initial);
        address.setBackground(field());
        root.addView(address, matchWrap());

        LinearLayout presets = new LinearLayout(this);
        presets.setOrientation(LinearLayout.HORIZONTAL);
        presets.setPadding(0, dp(10), 0, dp(10));
        presets.addView(chipButton("localhost:8787", () -> address.setText(DEFAULT_URL)), wrapWrapWithEndMargin(dp(8)));
        presets.addView(chipButton("10.0.2.2:8787", () -> address.setText(EMULATOR_HOST_URL)), wrapWrap());
        root.addView(presets, matchWrap());

        if (error != null) {
            TextView message = new TextView(this);
            message.setText(error);
            message.setTextColor(Color.rgb(255, 128, 134));
            message.setPadding(0, dp(4), 0, dp(10));
            root.addView(message, matchWrap());
        }

        Button connect = new Button(this);
        connect.setText("连接");
        connect.setAllCaps(false);
        connect.setTextColor(Color.rgb(20, 18, 15));
        connect.setTextSize(16);
        connect.setMinHeight(dp(48));
        connect.setBackgroundTintList(ColorStateList.valueOf(ACCENT));
        connect.setOnClickListener(view -> connect());
        root.addView(connect, matchWrap());

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BACKGROUND);
        scroll.addView(root, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));
        setContentView(insetFrame(scroll));
    }

    private Button chipButton(String label, Runnable action) {
        Button btn = new Button(this);
        btn.setText(label);
        btn.setAllCaps(false);
        btn.setTextColor(Color.rgb(220, 226, 235));
        btn.setTextSize(12);
        btn.setMinHeight(dp(36));
        btn.setPadding(dp(12), 0, dp(12), 0);
        btn.setBackgroundTintList(ColorStateList.valueOf(SURFACE));
        btn.setOnClickListener(v -> action.run());
        return btn;
    }

    private void connect() {
        String raw = address.getText().toString().trim();
        Uri uri = Uri.parse(raw);
        if (!isAllowedTelosUri(uri)) {
            showConnectForm(raw, "请输入本机回环 HTTP 地址（localhost / 10.0.2.2）或自托管 HTTPS 地址。");
            return;
        }
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        prefs.edit().putString(KEY_SERVER_URL, cleanOriginString(uri)).apply();
        activeOrigin = uri;
        showWebView(raw);
    }

    private static String cleanOriginString(Uri uri) {
        if (uri == null || uri.getScheme() == null || uri.getAuthority() == null) {
            return DEFAULT_URL;
        }
        return uri.getScheme().toLowerCase() + "://" + uri.getAuthority();
    }

    private static boolean isLocalOrLanHost(String host) {
        if ("localhost".equals(host) || "::1".equals(host) || host.endsWith(".local")) {
            return true;
        }
        String[] parts = host.split("\\.");
        if (parts.length != 4) return false;
        try {
            int[] octets = new int[4];
            for (int i = 0; i < 4; i++) {
                int v = Integer.parseInt(parts[i]);
                if (v < 0 || v > 255) return false;
                octets[i] = v;
            }
            if (octets[0] == 127 || octets[0] == 10 || octets[0] == 100) return true;
            if (octets[0] == 192 && octets[1] == 168) return true;
            return octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31;
        } catch (NumberFormatException ignored) {
            return false;
        }
    }

    private static boolean isAllowedTelosUri(Uri uri) {
        if (uri == null || uri.getUserInfo() != null) return false;
        String scheme = uri.getScheme();
        String host = uri.getHost();
        if (scheme == null || host == null || host.isEmpty()) return false;
        String lowerScheme = scheme.toLowerCase();
        String lowerHost = host.toLowerCase();
        if ("https".equals(lowerScheme)) return true;
        if ("http".equals(lowerScheme)) {
            return isLocalOrLanHost(lowerHost);
        }
        return false;
    }

    private static boolean sameOrigin(Uri a, Uri b) {
        if (a == null || b == null) return false;
        String sa = a.getScheme() == null ? "" : a.getScheme().toLowerCase();
        String sb = b.getScheme() == null ? "" : b.getScheme().toLowerCase();
        String ha = a.getHost() == null ? "" : a.getHost().toLowerCase();
        String hb = b.getHost() == null ? "" : b.getHost().toLowerCase();
        int pa = a.getPort() > 0 ? a.getPort() : ("https".equals(sa) ? 443 : 80);
        int pb = b.getPort() > 0 ? b.getPort() : ("https".equals(sb) ? 443 : 80);
        return sa.equals(sb) && ha.equals(hb) && pa == pb;
    }

    private void showWebView(String url) {
        webView = new WebView(this);
        webView.setBackgroundColor(BACKGROUND);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setTextZoom(100);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri destination = request.getUrl();
                if (sameOrigin(destination, activeOrigin)) {
                    return false;
                }
                if (destination != null && "/pair".equals(destination.getPath()) && isAllowedTelosUri(destination)) {
                    activeOrigin = destination;
                    getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                            .putString(KEY_SERVER_URL, cleanOriginString(destination))
                            .apply();
                    return false;
                }
                String scheme = destination.getScheme();
                if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, destination));
                    } catch (Exception ignored) {
                        runOnUiThread(() -> Toast.makeText(MainActivity.this,
                                "无法打开外部链接", Toast.LENGTH_SHORT).show());
                    }
                }
                return true;
            }
        });

        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setBackgroundColor(BACKGROUND);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(12), dp(4), dp(8), dp(4));

        TextView hostLabel = new TextView(this);
        hostLabel.setText("Telos · " + (activeOrigin != null && activeOrigin.getHost() != null ? activeOrigin.getHost() : "local"));
        hostLabel.setTextColor(Color.rgb(165, 175, 189));
        hostLabel.setTextSize(12);
        bar.addView(hostLabel, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));

        bar.addView(chipButton("刷新", () -> {
            if (webView != null) webView.reload();
        }), wrapWrapWithEndMargin(dp(6)));
        bar.addView(chipButton("切换", () -> showConnectForm(url, null)), wrapWrap());

        page.addView(bar, matchWrap());
        page.addView(webView, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(insetFrame(page));
        webView.loadUrl(url);
    }

    @SuppressWarnings("deprecation")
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
            String saved = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_SERVER_URL, DEFAULT_URL);
            showConnectForm(saved, null);
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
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

    private LinearLayout.LayoutParams wrapWrapWithEndMargin(int marginEnd) {
        LinearLayout.LayoutParams lp = wrapWrap();
        lp.setMarginEnd(marginEnd);
        return lp;
    }
}
