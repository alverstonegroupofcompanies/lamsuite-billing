import React from "react";
import { useLocation } from "react-router-dom";

class Boundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="m-6 rounded-lg border border-red-300 bg-red-50 p-5 text-sm text-red-900">
        <p className="font-bold">This screen stopped working.</p>
        <p className="mt-1">The rest of the till still works: open another tab, or try this one again.</p>
        <p className="mt-2 font-mono text-xs">{this.state.error.message}</p>
        <button
          onClick={() => this.setState({ error: null })}
          className="mt-3 rounded bg-red-700 px-3 py-1.5 font-semibold text-white"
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
