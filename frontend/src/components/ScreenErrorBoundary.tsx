import React from "react";
import { useLocation } from "react-router-dom";
import { AlertTriangle } from "lucide-react";

class Boundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="m-6 max-w-[560px] rounded border border-danger-line bg-surface p-5 text-sm text-ink">
        <p className="flex items-center gap-2 text-lg font-semibold text-danger">
          <AlertTriangle aria-hidden="true" className="h-5 w-5" /> This screen stopped working.
        </p>
        <p className="mt-1 text-ink-2">The rest of the till still works: open another screen, or try this one again.</p>
        <p className="mt-2 rounded bg-surface-subtle px-2 py-1 text-xs text-ink-2">{this.state.error.message}</p>
        <button
          onClick={() => this.setState({ error: null })}
          className="ui-focus mt-3 h-8 rounded border border-accent bg-accent px-3 font-medium text-accent-ink hover:bg-accent-hover"
        >
          Try again
        </button>
      </div>
    );
  }
}

/** Keeps one screen's crash from blanking the till; moving to another screen clears it. */
export const ScreenErrorBoundary: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Boundary key={useLocation().pathname}>{children}</Boundary>
);
