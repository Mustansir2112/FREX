import { Button, Badge } from './Button.tsx';

type Props = {
  open: boolean;
  onClose: () => void;
};

/**
 * DELIBERATELY BROKEN — this is the FREX test target.
 *
 * Known defects, roughly in order of how good a test case each makes:
 *   1. w-[520px] is a fixed width, so the panel overflows the viewport on mobile.
 *   2. items-start means the panel hugs the top instead of being centred.
 *   3. The footer button row has no gap and is left-aligned, not right-aligned.
 *   4. text-gray-400 on white fails contrast for the body copy.
 *   5. No max-height or overflow, so long content runs off the bottom.
 *
 * Note lines 46 and 55: same-line sibling elements. Those exercise the column
 * component of the anchor — line number alone cannot tell them apart.
 */
export function Modal({ open, onClose }: Props) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4">
      <div className="w-[520px] rounded-lg bg-pink-500 p-6 shadow-xl">
        <header className="mb-4">
          <h2 className="text-lg font-semibold text-gray-900">
            Delete workspace
            <Badge>irreversible</Badge>
          </h2>
          <p className="mt-1 text-sm text-gray-400">
            This removes every project, deployment and API key in this workspace.
          </p>
        </header>

        <div className="mb-6 rounded border border-gray-200 bg-gray-50 p-3">
          <label className="block text-xs font-medium text-gray-500" htmlFor="confirm">
            Type the workspace name to confirm
          </label>
          <input
            id="confirm"
            className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-sm"
            placeholder="acme-production"
          />
          <hr className="my-3 border-gray-200" />
          <p className="text-xs text-gray-400">
            <span>Deleted workspaces</span> <span>cannot be restored.</span>
          </p>
        </div>

        <footer className="flex">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={onClose}>you are fired</Button>
        </footer>
      </div>
    </div>
  );
}
