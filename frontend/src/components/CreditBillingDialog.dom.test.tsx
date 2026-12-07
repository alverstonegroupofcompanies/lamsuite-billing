import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { CreditStatusBanner, CreditBlockedDialog, type CustomerCreditStatus } from './CreditControlBilling';

const graceStatus: CustomerCreditStatus = {
  credit_control_enabled: true,
  is_walk_in: false,
  status: 'overdue_in_grace',
  credit_hold: false,
  never_block: false,
  block_scope: 'credit_sales_only',
  overdue_amount: 1250,
  min_overdue_amount: 0,
  oldest_due_date: '2026-12-31',
  days_overdue: 5,
  grace_days_left: 10,
  grace_ended_date: '2027-01-15',
  block_starts_on: '2027-01-16',
  overdue_invoices: [
    {
      id: 1,
      invoice_number: 'INV-101',
      invoice_date: '2026-12-01',
      due_date: '2026-12-31',
      grand_total: 1250,
      unpaid_amount: 1250,
      days_overdue: 5,
    },
  ],
};

const blockedStatus: CustomerCreditStatus = {
  ...graceStatus,
  status: 'blocked',
  days_overdue: 20,
  grace_days_left: 0,
};

describe('CreditStatusBanner & CreditBlockedDialog', () => {
  it('renders non-blocking grace banner with overdue details and receive payment shortcut', () => {
    const onReceivePayment = vi.fn();
    render(<CreditStatusBanner creditStatus={graceStatus} onReceivePayment={onReceivePayment} />);

    expect(screen.getByText(/1,250.00/)).toBeTruthy();
    expect(screen.getByText(/2026-12-31/)).toBeTruthy();
    expect(screen.getByText(/10 day\(s\) left in grace/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Receive payment/i }));
    expect(onReceivePayment).toHaveBeenCalledTimes(1);
  });

  it('supports keyboard shortcuts and cash-only vs all_sales scope in CreditBlockedDialog', () => {
    const onReceivePayment = vi.fn();
    const onOverrideSubmit = vi.fn();
    const onCashOnly = vi.fn();
    const onChangeCustomer = vi.fn();

    const { rerender } = render(
      <CreditBlockedDialog
        open={true}
        customerName="Apex Clinic"
        creditStatus={blockedStatus}
        onReceivePayment={onReceivePayment}
        onOverrideSubmit={onOverrideSubmit}
        onContinueCashOnly={onCashOnly}
        onChangeCustomer={onChangeCustomer}
      />
    );

    expect(screen.getByText(/INV-101/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Continue as cash-only/i })).toBeTruthy();

    // Keyboard shortcut '1' triggers Receive payment now
    fireEvent.keyDown(document, { key: '1' });
    expect(onReceivePayment).toHaveBeenCalledTimes(1);

    // Keyboard shortcut '3' triggers Continue as cash-only
    fireEvent.keyDown(document, { key: '3' });
    expect(onCashOnly).toHaveBeenCalledTimes(1);

    // all_sales hides Continue as cash-only
    rerender(
      <CreditBlockedDialog
        open={true}
        customerName="Apex Clinic"
        creditStatus={{ ...blockedStatus, block_scope: 'all_sales' }}
        onReceivePayment={onReceivePayment}
        onOverrideSubmit={onOverrideSubmit}
        onContinueCashOnly={onCashOnly}
        onChangeCustomer={onChangeCustomer}
      />
    );
    expect(screen.queryByRole('button', { name: /Continue as cash-only/i })).toBeNull();
  });
});
