import { IssueTrackerKind } from "@t3tools/contracts/issue";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { ISSUES_PANEL_REF, PULL_REQUESTS_PANEL_REF, useRightPanelStore } from "~/rightPanelStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+shift+]", command: "thread.next", when: "!previewFocus && !previewOpen" },
    { key: "mod+1", command: "thread.jump.1", when: "!previewFocus" },
    { key: "ctrl+e", command: "thread.next", when: "!terminalFocus" },
    { key: "ctrl+q", command: "thread.previous", when: "!terminalFocus" },
    { key: "alt+y", command: "commandPalette.toggle", when: "rightPanelOpen" },
    { key: "alt+u", command: "commandPalette.toggle", when: "!rightPanelOpen" },
    { key: "alt+j", command: "thread.next", when: "rightPanelOpen" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});

it("keeps custom thread shortcuts working after the composer takes focus", async () => {
  const first = threadWithHistory("thread-a", 1);
  const second = threadWithHistory("thread-b", 1);
  const third = threadWithHistory("thread-c", 1);
  const threads = [first, second, third];
  using _environment = installFakeEnvironment(threads);
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  await page.viewport(1400, 900);
  const path = (id: string) => `/${ENVIRONMENT_ID}/${id}`;
  await using app = await openApp(path(first.id));
  const composer = page.getByTestId("composer-editor");
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}e{/Control}");
  await vi.waitFor(() => expect(app.router.history.location.pathname).toBe(path(second.id)));
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}e{/Control}");
  await vi.waitFor(() => expect(app.router.history.location.pathname).toBe(path(third.id)));
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}q{/Control}");
  await vi.waitFor(() => expect(app.router.history.location.pathname).toBe(path(second.id)));

  const input = document.createElement("input");
  document.body.append(input);
  using _input = { [Symbol.dispose]: () => input.remove() };
  for (const attribute of ["data-keybinding-capture", "data-terminal-owner"]) {
    input.setAttribute(attribute, attribute === "data-terminal-owner" ? "drawer" : "");
    input.focus();
    await userEvent.keyboard("{Control>}e{/Control}");
    expect(app.router.history.location.pathname).toBe(path(second.id));
    input.removeAttribute(attribute);
  }

  // A focused widget that claims a thread jump (the SSH host suggestions) keeps it.
  input.addEventListener("keydown", (event) => event.stopPropagation());
  input.focus();
  await userEvent.keyboard("{Meta>}1{/Meta}");
  expect(app.router.history.location.pathname).toBe(path(second.id));
});

// A linked issue makes the fake environment report issue support.
const threadWithIssue = (id: string) => ({
  ...threadWithHistory(id, 1),
  issues: [
    {
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "acme/app",
      key: "1",
      projectId: PROJECT_ID,
      url: "https://github.com/acme/app/issues/1",
      source: "manual" as const,
      linkedAt: "2026-01-01T00:00:00.000Z",
      displayKey: "#1",
      title: "Issue",
    },
  ],
});

const openIssuesPanel = () =>
  useRightPanelStore.getState().openIssue(ISSUES_PANEL_REF, {
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    tracker: "github",
    host: "github.com",
    scope: "acme/app",
    key: "1",
  });
const openPullRequestsPanel = () =>
  useRightPanelStore.getState().openPullRequest(PULL_REQUESTS_PANEL_REF, {
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    repository: "acme/app",
    number: 1,
  });

it.each([
  { path: "/issues", openPanel: openIssuesPanel },
  { path: "/pull-requests", openPanel: openPullRequestsPanel },
])("matches shortcuts against the page's own right panel on $path", async ({ path, openPanel }) => {
  useRightPanelStore.setState({ byThreadKey: {} });
  using _environment = installFakeEnvironment([threadWithIssue("thread-a")]);
  await page.viewport(1400, 900);
  await using app = await openApp(path);
  await expect.element(page.getByText("Thread thread-a").first()).toBeVisible();

  await userEvent.keyboard("{Alt>}y{/Alt}");
  expect(isCommandPaletteOpen()).toBe(false);

  openPanel();
  await userEvent.keyboard("{Alt>}u{/Alt}");
  expect(isCommandPaletteOpen()).toBe(false);
  await userEvent.keyboard("{Alt>}y{/Alt}");
  await vi.waitFor(() => expect(isCommandPaletteOpen()).toBe(true));
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(isCommandPaletteOpen()).toBe(false));

  await userEvent.keyboard("{Alt>}j{/Alt}");
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/thread-a`),
  );
});

it("treats a page's panel as closed once no environment supports the page", async () => {
  useRightPanelStore.setState({ byThreadKey: {} });
  using _environment = installFakeEnvironment([threadWithIssue("thread-a")]);
  await page.viewport(1400, 900);
  await using _app = await openApp("/issues");
  await expect.element(page.getByText("Thread thread-a").first()).toBeVisible();
  openIssuesPanel();

  using _withoutIssues = installFakeEnvironment([threadWithHistory("thread-a", 1)]);
  await expect.element(page.getByText("Issues unavailable")).toBeVisible();
  await userEvent.keyboard("{Alt>}y{/Alt}");
  expect(isCommandPaletteOpen()).toBe(false);
  await userEvent.keyboard("{Alt>}u{/Alt}");
  await vi.waitFor(() => expect(isCommandPaletteOpen()).toBe(true));
});
