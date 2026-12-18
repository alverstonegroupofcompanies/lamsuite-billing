/**
 * Dev-only gallery of the shared components, with realistic pharmacy data.
 * Served by `npm run dev` at /ui-gallery.html; not included in the build.
 */
import "../lib/platform/polyfills";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-ext-400.css";
import "@fontsource/ibm-plex-sans/latin-ext-500.css";
import "@fontsource/ibm-plex-sans/latin-ext-600.css";
import "@fontsource/noto-sans-malayalam/malayalam-400.css";
import "@fontsource/noto-sans-malayalam/malayalam-600.css";
import "../index.css";
import React, { useMemo, useState } from "react";
import ReactDOM from "react-dom/client";
import { FileText, Pause, Plus, Printer, RotateCcw, Search, Settings2, Trash2 } from "lucide-react";
import { ModalStackProvider } from "../lib/modal/CentralModalManager";
import {
  Banner,
  Button,
  Checkbox,
  Combobox,
  ConfirmDialog,
  ConfirmProvider,
  DataTable,
  DatePicker,
  Dialog,
  Drawer,
  EmptyState,
  ErrorState,
  Field,
  FormFlow,
  IconButton,
  Input,
  Kbd,
  LoadingState,
  MenuButton,
  NumberInput,
  OfflineBanner,
  RadioGroup,
  Select,
  StatusTag,
  Switch,
  TabBar,
  ToastProvider,
  Tooltip,
  formatINR,
  useToast,
  type Column,
  type SortState,
} from "../components/ui";

type Row = { id: number; bill: string; date: string; customer: string; items: number; mode: string; amount: number; status: "Paid" | "Credit" | "Cancelled" };

const names = ["Suresh Menon", "Lakshmi Nair", "Walk-in", "Fathima Beevi", "Joseph Kurian", "ശ്രീജ പി.", "Anil Kumar", "Walk-in"];
const modes = ["Cash", "UPI", "Card", "Credit"];
const rows: Row[] = Array.from({ length: 2400 }, (_, i) => ({
  id: i,
  bill: `SB/26-27/${String(4812 - i).padStart(5, "0")}`,
  date: `${String(17 - (i % 17)).padStart(2, "0")}/12/2026`,
  customer: names[i % names.length],
  items: 1 + ((i * 7) % 14),
  mode: modes[i % 4],
  amount: Math.round(((i * 7919) % 480000) + 2500) / 100,
  status: i % 23 === 5 ? "Cancelled" : i % 4 === 3 ? "Credit" : "Paid",
}));

const doctors = [
  { value: "1", label: "Dr. Anitha Varghese", detail: "KMC 45812" },
  { value: "2", label: "Dr. Rajesh Nair", detail: "KMC 39021" },
  { value: "3", label: "Dr. Mohammed Ashraf", detail: "KMC 51177" },
  { value: "4", label: "Dr. Susan Thomas", detail: "KMC 28840" },
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded border border-line bg-surface">
      <h2 className="border-b border-line-soft px-4 py-2 text-sm font-medium text-ink-2">{title}</h2>
      <div className="p-4">{children}</div>
    </section>
  );
}

function Gallery() {
  const { notify } = useToast();
  const [tab, setTab] = useState<"bills" | "returns" | "notes">("bills");
  const [mode, setMode] = useState<string | null>("cash");
  const [docQuery, setDocQuery] = useState("");
  const [doc, setDoc] = useState<string | null>(null);
  const [disc, setDisc] = useState<number | null>(22.34);
  const [date, setDate] = useState<string | null>("2026-12-17");
  const [expiry, setExpiry] = useState<string | null>("2027-03-31");
  const [print, setPrint] = useState(true);
  const [sms, setSms] = useState(false);
  const [tax, setTax] = useState<"incl" | "excl">("incl");
  const [dialog, setDialog] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [sort, setSort] = useState<SortState>(null);
  const [active, setActive] = useState(0);

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const k = sort.key as keyof Row;
    const copy = [...rows].sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0));
    return sort.direction === "desc" ? copy.reverse() : copy;
  }, [sort]);

  const total = useMemo(() => rows.reduce((s, r) => s + (r.status === "Cancelled" ? 0 : r.amount), 0), []);

  const columns: Column<Row>[] = [
    { key: "bill", header: "Bill no.", width: 150, sortable: true, render: (r) => r.bill },
    { key: "date", header: "Date", width: 100, render: (r) => r.date },
    { key: "customer", header: "Customer", sortable: true, render: (r) => r.customer },
    { key: "items", header: "Items", width: 64, numeric: true, render: (r) => r.items },
    { key: "mode", header: "Paid by", width: 84, render: (r) => r.mode },
    {
      key: "status",
      header: "Status",
      width: 112,
      render: (r) => (
        <StatusTag tone={r.status === "Paid" ? "ok" : r.status === "Credit" ? "warn" : "danger"}>{r.status}</StatusTag>
      ),
    },
    { key: "amount", header: "Amount", width: 120, numeric: true, sortable: true, render: (r) => formatINR(r.amount), footer: formatINR(total) },
  ];

  return (
    <div className="mx-auto flex max-w-[1320px] flex-col gap-4 p-4">
      <header className="flex items-center gap-3">
        <h1 className="text-lg font-semibold text-ink">Shared components</h1>
        <span className="text-sm text-ink-3">Direction A “Ledger” · dev only</span>
        <span className="flex-1" />
        <span className="text-sm text-ink-2">ശ്രീ ദുർഗ മെഡിക്കൽസ്</span>
      </header>

      <OfflineBanner retryInSeconds={12} onRetry={() => notify({ tone: "info", title: "Retrying…" })} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Section title="Buttons, key hints and tags">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" shortcut="F12" onClick={() => notify({ tone: "ok", title: "Bill SB/26-27/04812 saved", description: "₹1,321.00 by UPI" })}>
              Settle
            </Button>
            <Button icon={Pause} shortcut="Alt+H">Hold</Button>
            <Button icon={RotateCcw} shortcut="Alt+L">Recall (2)</Button>
            <Button variant="ghost" icon={Search} shortcut="F6">Find bill</Button>
            <Button variant="danger" icon={Trash2} onClick={() => setConfirm(true)}>Clear bill</Button>
            <Button variant="primary" loading>Saving</Button>
            <Button disabled>Disabled</Button>
            <Tooltip label="Print preview" shortcut="Ctrl+P">
              <IconButton icon={Printer} label="Print preview" shortcut="Ctrl+P" />
            </Tooltip>
            <MenuButton
              label="More"
              icon={Settings2}
              items={[
                { id: "q", label: "Save as quotation", icon: FileText, onSelect: () => notify({ tone: "info", title: "Saved as quotation" }), shortcut: "Ctrl+Q" },
                { id: "o", label: "Save as order", onSelect: () => {}, shortcut: "Ctrl+O" },
                { id: "c", label: "Columns…", onSelect: () => {} },
                { id: "x", label: "Sales charges", onSelect: () => {}, disabled: true },
              ]}
            />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <StatusTag tone="ok">In stock</StatusTag>
            <StatusTag tone="warn">Near expiry</StatusTag>
            <StatusTag tone="danger">Out of stock</StatusTag>
            <StatusTag tone="neutral">Sch H</StatusTag>
            <StatusTag tone="info">Draft</StatusTag>
            <span className="ml-2 flex items-center gap-1 text-xs text-ink-3">
              <Kbd keys="Alt+E" /> edit batch / expiry
            </span>
          </div>
        </Section>

        <Section title="Fields (Enter moves to the next field)">
          <FormFlow className="grid grid-cols-2 gap-3" onComplete={() => setDialog(true)}>
            <Field label="Customer" shortcut="Alt+C">
              {(p) => <Input {...p} defaultValue="Suresh Menon" />}
            </Field>
            <Field label="Mobile" shortcut="Alt+M" error="Enter a 10-digit mobile number">
              {(p) => <Input {...p} defaultValue="98470 1234" inputMode="tel" />}
            </Field>
            <Field label="Doctor" shortcut="Alt+D">
              {(p) => (
                <Combobox {...p} value={doc} onChange={(v) => setDoc(v)} query={docQuery} onQueryChange={setDocQuery} options={doctors} placeholder="Search doctor" onCreate={(q) => notify({ tone: "info", title: `Add doctor “${q}”` })} />
              )}
            </Field>
            <Field label="Paid by">
              {(p) => (
                <Select {...p} value={mode} onChange={setMode} options={[{ value: "cash", label: "Cash" }, { value: "upi", label: "UPI" }, { value: "card", label: "Card" }, { value: "credit", label: "Credit", detail: "limit ₹5,000" }]} />
              )}
            </Field>
            <Field label="Bill discount" hint="Shown as ₹ at rest">
              {(p) => <NumberInput {...p} value={disc} onValueChange={setDisc} prefix="₹" />}
            </Field>
            <Field label="Bill date">{(p) => <DatePicker {...p} value={date} onChange={setDate} />}</Field>
            <Field label="Expiry" hint="Alt+↓ opens the calendar">{(p) => <DatePicker {...p} value={expiry} onChange={setExpiry} />}</Field>
            <Field label="Remarks">{(p) => <Input {...p} placeholder="Optional" />}</Field>
          </FormFlow>
          <div className="mt-4 flex flex-wrap items-start gap-6">
            <Checkbox label="Print after saving" checked={print} onChange={(e) => setPrint(e.target.checked)} />
            <Switch label="Send bill by SMS" description="Uses 1 SMS credit" checked={sms} onChange={(e) => setSms(e.target.checked)} />
            <RadioGroup name="tax" label="Prices" direction="row" value={tax} onChange={setTax} options={[{ value: "incl", label: "GST inclusive" }, { value: "excl", label: "GST exclusive" }]} />
          </div>
        </Section>
      </div>

      <Section title="Data table: 2,400 bills, virtualised (focus it, then ↑ ↓ PgUp PgDn Home End Enter)">
        <TabBar
          ariaLabel="Documents"
          idPrefix="g"
          activeId={tab}
          onChange={setTab}
          tabs={[
            { id: "bills", label: "Bills", count: rows.length, hint: "Alt+1" },
            { id: "returns", label: "Sales returns", count: 14, hint: "Alt+2" },
            { id: "notes", label: "Debit notes", count: 0, hint: "Alt+3" },
          ]}
        />
        {tab === "bills" && (
          <DataTable
            className="mt-3 h-[340px]"
            label="Bills"
            columns={columns}
            rows={sorted}
            rowKey={(r) => r.id}
            sort={sort}
            onSortChange={setSort}
            activeIndex={active}
            onActiveIndexChange={setActive}
            onRowActivate={() => setDrawer(true)}
          />
        )}
        {tab === "returns" && <LoadingState className="mt-3" label="Loading sales returns…" />}
        {tab === "notes" && (
          <EmptyState className="mt-3" title="No debit notes yet" description="Raise a debit note from a bill when a customer owes more." action={<Button icon={Plus}>New debit note</Button>} />
        )}
      </Section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Section title="Error state">
          <ErrorState title="Could not load the stock ledger" description="The server did not answer in 15 s. Check the connection, then try again." onRetry={() => {}} />
        </Section>
        <Section title="Banners">
          <div className="-m-4 flex flex-col">
            <Banner tone="danger" title="This store is disabled">Contact your administrator to bill again.</Banner>
            <Banner tone="warn" title="Licence ends in 6 days" />
            <Banner tone="ok" title="All saves reached the server" />
          </div>
        </Section>
        <Section title="Dialogs">
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setDialog(true)}>Open dialog</Button>
            <Button onClick={() => setDrawer(true)}>Open drawer</Button>
            <Button variant="danger" onClick={() => setConfirm(true)}>Confirm (danger)</Button>
          </div>
        </Section>
      </div>

      <Dialog
        open={dialog}
        onClose={() => setDialog(false)}
        title="Edit batch and expiry"
        description="Augmentin 625 Duo · line 2"
        footerStart={<span className="flex items-center gap-1.5"><Kbd keys="Enter" /> next field <Kbd keys="Esc" /> close</span>}
        footer={
          <>
            <Button onClick={() => setDialog(false)}>Cancel</Button>
            <Button variant="primary" shortcut="Ctrl+Enter" onClick={() => setDialog(false)}>Save</Button>
          </>
        }
      >
        <FormFlow className="grid grid-cols-2 gap-3">
          <Field label="Batch" required>{(p) => <Input {...p} defaultValue="AUG2611B" />}</Field>
          <Field label="Expiry" required>{(p) => <DatePicker {...p} value={expiry} onChange={setExpiry} />}</Field>
          <Field label="MRP">{(p) => <NumberInput {...p} value={204.4} onValueChange={() => {}} prefix="₹" />}</Field>
          <Field label="Paid by">{(p) => <Select {...p} value={mode} onChange={setMode} options={[{ value: "cash", label: "Cash" }, { value: "upi", label: "UPI" }]} />}</Field>
        </FormFlow>
      </Dialog>
      <ConfirmDialog
        open={confirm}
        tone="danger"
        title="Clear this bill?"
        message="All 9 lines and the customer details will be removed. This cannot be undone."
        confirmLabel="Clear bill"
        onConfirm={() => setConfirm(false)}
        onCancel={() => setConfirm(false)}
      />
      <Drawer open={drawer} onClose={() => setDrawer(false)} title={rows[active]?.bill ?? "Bill"} footer={<Button variant="primary" icon={Printer}>Reprint</Button>}>
        <dl className="grid grid-cols-2 gap-y-2 text-sm">
          <dt className="text-ink-2">Customer</dt>
          <dd>{rows[active]?.customer}</dd>
          <dt className="text-ink-2">Amount</dt>
          <dd className="tabular">{formatINR(rows[active]?.amount)}</dd>
        </dl>
      </Drawer>
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <ModalStackProvider>
        <ConfirmProvider>
          <ToastProvider>
            <Gallery />
          </ToastProvider>
        </ConfirmProvider>
      </ModalStackProvider>
    </React.StrictMode>,
  );
}
