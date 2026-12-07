import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CreditControlPage } from './CreditControlPage';

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockPut = vi.fn();

vi.mock('../services/api', () => ({
  api: {
    get: (...args: any[]) => mockGet(...args),
    post: (...args: any[]) => mockPost(...args),
    put: (...args: any[]) => mockPut(...args),
  },
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, name: 'Owner', role: 'store_owner' },
    activeStoreId: 1,
  }),
}));

describe('CreditControlPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockImplementation((url: string) => {
      if (url.includes('/credit-control/dashboard')) {
        return Promise.resolve({
          data: {
            status_counts: { ok: 10, due_soon: 2, overdue_in_grace: 3, blocked: 1 },
            aging: {
              rows: [
                {
                  customer_id: 5,
                  customer_name: 'Apex Clinic',
                  phone: '9999999999',
                  credit_status: 'blocked',
                  current: 100,
                  days_1_15: 200,
                  days_16_30: 300,
                  days_31_60: 400,
                  days_61_90: 500,
                  days_91_plus: 600,
                  total_outstanding: 2100,
                },
              ],
              totals: {
                current: 100,
                days_1_15: 200,
                days_16_30: 300,
                days_31_60: 400,
                days_61_90: 500,
                days_91_plus: 600,
                total_outstanding: 2100,
              },
            },
            overdue_invoices: [],
            upcoming_dues: [],
            blocked_customers: [
              { id: 5, name: 'Apex Clinic', phone: '9999999999', current_balance: 2100, credit_hold: false },
            ],
            overrides: [],
            notifications: [],
          },
        });
      }
      if (url.includes('/credit-control/settings')) {
        return Promise.resolve({
          data: {
            settings: {
              credit_control_enabled: true,
              default_credit_days: 30,
              default_grace_days: 15,
              block_after_grace: true,
              block_scope: 'credit_sales_only',
              min_overdue_amount: 0,
              allow_override: true,
              override_reason_required: true,
              override_max_extension_days: 30,
              reminder_days_before: [3, 1],
              notify_on_due_date: true,
              notify_on_grace_start: true,
              final_notice_days_before_block: 2,
              daily_check_time: '09:00',
              channels: { in_app: true, email: false, sms: false, whatsapp: false },
              customer_reminders_enabled: false,
              locked_fields: [],
              version: 1,
            },
            versions: [],
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
    mockPost.mockResolvedValue({ data: { counts: { ok: 8, due_soon: 2, overdue_in_grace: 3, blocked: 3 } } });
    mockPut.mockResolvedValue({ data: { success: true } });
  });

  it('renders dashboard status counts and 6-bucket aging', async () => {
    render(<CreditControlPage />);
    await waitFor(() => expect(screen.getByText('Apex Clinic')).toBeTruthy());
    expect(screen.getByText('Current')).toBeTruthy();
    expect(screen.getByText('1-15d')).toBeTruthy();
    expect(screen.getByText('16-30d')).toBeTruthy();
    expect(screen.getByText('31-60d')).toBeTruthy();
    expect(screen.getByText('61-90d')).toBeTruthy();
    expect(screen.getByText('>90d')).toBeTruthy();
  });

  it('previews impact before saving credit control settings', async () => {
    render(<CreditControlPage />);
    await waitFor(() => expect(screen.getByText('Settings')).toBeTruthy());
    fireEvent.click(screen.getByText('Settings'));

    await waitFor(() => expect(screen.getByText('Preview Impact')).toBeTruthy());
    fireEvent.click(screen.getByText('Preview Impact'));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/admin/credit-control/settings/preview', expect.any(Object)));
    expect(await screen.findByText(/Would block 3 customer/i)).toBeTruthy();
  });
});
