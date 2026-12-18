import React, { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import {
  counterSessionService,
  type CounterSessionState,
} from "../lib/auth/counterSessionService";

interface AccessGateProps {
  menu: string;
  children: React.ReactNode;
}

/**
 * PRF-001: the counter's permission document decides what this till opens.
 *
 * There is no signed-in person to ask, so a route refuses when the document
 * this counter carries leaves its module out — and says who can change it. A
 * till holding no document defers to the store's own menu ceiling rather than
 * inventing a surface of its own.
 */
export const AccessGate: React.FC<AccessGateProps> = ({ menu, children }) => {
  const [session, setSession] = useState<CounterSessionState>(() => counterSessionService.state());

  useEffect(() => {
    setSession(counterSessionService.state());
    return counterSessionService.subscribe(setSession);
  }, []);

  const granted = counterSessionService.allowsModule(menu);

  if (!granted) {
    const counterLabel = session.counterName || session.counterCode || "This counter";

    return (
      <div className="flex h-full min-h-[60vh] items-center justify-center p-6">
        <div role="alert" className="w-full max-w-[440px] space-y-2 rounded border border-line bg-surface p-6 text-center">
          <ShieldAlert aria-hidden="true" className="mx-auto h-6 w-6 text-warn" />
          <h2 className="text-lg font-semibold text-ink">Access restricted</h2>
          <p className="text-sm text-ink-2">
            {counterLabel} is not allowed to open this screen. The store owner sets what this
            counter may open in Admin Panel → Counters.
          </p>
        </div>
      </div>
    );
  }

  return <>{children}</>;
};
