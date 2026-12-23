import {
  effect,
  keymap,
  mount,
  openUrl,
  signal,
  Text,
  View,
  WebView,
  type WebViewNavigation,
  type WebViewRef,
} from "nsh";
import { Application, Window } from "nsh/desktop";
import process from "process";
import { type ShellActions, syncApplicationMenu } from "./src/menu";
import {
  parseShellTargetUrl,
  parseWebViewBridgeMessage,
  TOGGLE_SETTINGS_SCRIPT,
  WEBVIEW_BOOTSTRAP_SCRIPT,
} from "./src/webview-bridge";

function MissingTargetView() {
  return (
    <View
      testID="missing-target-view"
      class="flex-1 items-center justify-center bg-background px-8"
    >
      <View class="w-full max-w-[520px]" style={{ gap: 10 }}>
        <Text class="text-[17px] font-semibold text-foreground">
          No DeepSeek Harness server URL
        </Text>
        <Text class="text-[13px] text-muted-foreground">
          This viewer is managed by the dsh-shell plugin. Launch DeepSeek
          Harness via `dsh web` so the plugin supplies DSH_SHELL_URL.
        </Text>
      </View>
    </View>
  );
}

function MainWorkspace(props: {
  targetUrl: string | null;
  showMainWindow: () => void;
}) {
  let web: WebViewRef | undefined;
  const nav = signal<WebViewNavigation | null>(null);
  const webError = signal<string | null>(null);

  const actions: ShellActions = {
    canGoBack: () => !!nav()?.canGoBack,
    canGoForward: () => !!nav()?.canGoForward,
    hasUrl: () => props.targetUrl !== null,
    currentUrl: () => props.targetUrl,
    goBack: () => web?.goBack(),
    goForward: () => web?.goForward(),
    reload: () => {
      webError.set(null);
      web?.reload();
    },
    openSettings: () => {
      if (!web || !props.targetUrl) return;
      web.injectJavaScript(TOGGLE_SETTINGS_SCRIPT);
    },
    showMainWindow: props.showMainWindow,
  };

  effect(() => {
    syncApplicationMenu(actions);
  });

  keymap.bind(
    {
      "mod+,": () => actions.openSettings(),
      "mod+r": () => actions.reload(),
      "mod+[": () => actions.goBack(),
      "mod+]": () => actions.goForward(),
      "mod+shift+o": () => {
        if (props.targetUrl) void openUrl(props.targetUrl);
      },
    },
    { when: "always" },
  );

  return (
    <View testID="shell-root" class="flex-1 bg-background">
      <If when={webError() !== null}>
        <View
          testID="webview-error-banner"
          class="flex-row items-center justify-between border-b border-border bg-destructive/10 px-3 py-1.5"
        >
          <Text class="text-xs text-foreground">
            WebView error: {webError()}
          </Text>
          <View
            role="button"
            onPress={() => actions.reload()}
            class="rounded px-2 py-0.5 hover:bg-accent"
          >
            <Text class="text-xs font-medium text-foreground">Retry</Text>
          </View>
        </View>
      </If>

      <View class="flex-1">
        <If when={props.targetUrl !== null} else={<MissingTargetView />}>
          <WebView
            testID="dsh-webview"
            ref={web}
            src={props.targetUrl ?? "about:blank"}
            style={{ flex: 1 }}
            injectedJavaScriptBeforeContentLoaded={WEBVIEW_BOOTSTRAP_SCRIPT}
            desktop={{ allowsBackForwardNavigationGestures: true }}
            onNavigationStateChange={(nextNav) => nav.set(nextNav)}
            onLoad={() => webError.set(null)}
            onError={(event) => webError.set(event.message)}
            onMessage={(event) => {
              const message = parseWebViewBridgeMessage(event.data);
              if (message?.type === "openExternal") {
                void openUrl(message.url);
              }
            }}
          />
        </If>
      </View>
    </View>
  );
}

export function App() {
  const targetUrl = parseShellTargetUrl(process.env.DSH_SHELL_URL);
  const profile = process.env.DSH_SHELL_PROFILE?.trim();
  const windowOpen = signal(true);

  const showMainWindow = () => {
    windowOpen.set(true);
    Window.get("main")?.focus();
  };

  Application.on("reopen", showMainWindow);

  const titleBar =
    process.platform === "macos"
      ? ({ style: "default" } as const)
      : ({ style: "hidden", height: 0, controls: "app" } as const);

  const title =
    profile && profile !== "web"
      ? `DeepSeek Harness (${profile})`
      : "DeepSeek Harness";

  return (
    <Window
      id="main"
      title={title}
      defaultSize={{ width: 1280, height: 840 }}
      minSize={{ width: 760, height: 520 }}
      restoreBounds
      titleBar={titleBar}
      open={windowOpen()}
      onOpenChange={({ open }) => windowOpen.set(open)}
    >
      <MainWorkspace targetUrl={targetUrl} showMainWindow={showMainWindow} />
    </Window>
  );
}

mount(App);
