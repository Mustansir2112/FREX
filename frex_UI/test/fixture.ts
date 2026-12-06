/**
 * A DOM fixture mirroring what the plugin actually emits.
 *
 * The attribute values here are copied from real `collectJsxElements` output on
 * fixtures/broken-app/src/Modal.tsx, so this exercises the same shapes the
 * picker will meet in the browser — including the two same-line <span>s and a
 * <Button> whose DOM tagName differs from its JSX tag.
 */
export const MODAL_HTML = `
<div data-frex-id="597eb479" data-frex-loc="src/Modal.tsx:25:5" data-frex-tag="div" class="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4">
  <div data-frex-id="ab875c3c" data-frex-loc="src/Modal.tsx:26:7" data-frex-tag="div" class="w-[520px] rounded-lg bg-white p-6 shadow-xl">
    <header data-frex-id="b924b702" data-frex-loc="src/Modal.tsx:27:9" data-frex-tag="header" class="mb-4">
      <h2 data-frex-id="abaead47" data-frex-loc="src/Modal.tsx:28:11" data-frex-tag="h2" class="text-lg font-semibold text-gray-900">
        Delete workspace
        <span class="ml-2 rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-400">irreversible</span>
      </h2>
      <p data-frex-id="f257817a" data-frex-loc="src/Modal.tsx:32:11" data-frex-tag="p" class="mt-1 text-sm text-gray-400">
        This removes every project.
      </p>
    </header>
    <div data-frex-id="8e53323f" data-frex-loc="src/Modal.tsx:37:9" data-frex-tag="div" class="mb-6 rounded border p-3">
      <hr data-frex-id="bee21687" data-frex-loc="src/Modal.tsx:46:11" data-frex-tag="hr" class="my-3 border-gray-200" />
      <p data-frex-id="2dcb8e97" data-frex-loc="src/Modal.tsx:47:11" data-frex-tag="p" class="text-xs text-gray-400">
        <span data-frex-id="b7c01b28" data-frex-loc="src/Modal.tsx:48:13" data-frex-tag="span">Deleted workspaces</span>
        <span data-frex-id="977e845e" data-frex-loc="src/Modal.tsx:48:45" data-frex-tag="span">cannot be restored.</span>
      </p>
    </div>
    <footer data-frex-id="c8563719" data-frex-loc="src/Modal.tsx:52:9" data-frex-tag="footer" class="flex">
      <button data-frex-id="bd10d84c" data-frex-loc="src/Modal.tsx:53:11" data-frex-tag="Button" class="px-3 py-1.5 rounded">
        <span class="label">Cancel</span>
      </button>
    </footer>
  </div>
</div>
<frex-agent-root><div id="frex-ui"><button id="frex-btn">FREX</button></div></frex-agent-root>
`;

/** The <span> inside <Badge>, which does NOT spread props — so it is unannotated. */
export const UNANNOTATED_BADGE_SELECTOR = 'h2 > span';
/** The <span> inside the annotated <Button>, also unannotated (plain child). */
export const BUTTON_LABEL_SELECTOR = 'button > span.label';
