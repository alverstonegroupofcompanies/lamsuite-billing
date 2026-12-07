import { describe, it, expect } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { App } from "./App";
import { I18nProvider } from "./lib/i18n/I18nContext";

describe("App boot", () => {
  it("transitions past Initializing screen", async () => {
    render(
      <I18nProvider>
        <App />
      </I18nProvider>
    );

    await waitFor(
      () => {
        expect(screen.queryByText(/Initializing LamSuite/i)).toBeNull();
      },
      { timeout: 6000 }
    );
  });
});
