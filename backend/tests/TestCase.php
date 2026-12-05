<?php

namespace Tests;

use Illuminate\Foundation\Testing\TestCase as BaseTestCase;

abstract class TestCase extends BaseTestCase
{
    /**
     * ONL-001: a phase-1 till stamps every write with one command id. Tests
     * speak for that till, so a write that does not name its own key gets a
     * fresh one — exactly as the client would. Tests about the refusal itself
     * set this to false.
     */
    protected bool $autoIdempotencyKey = true;

    /**
     * Q12 (CR 2026-12-05): the number the store series prints by default for a
     * document type tail and a financial year, e.g. docNo('INV', '2026-27', 1)
     * is INV/2627/000001.
     */
    protected function docNo(string $tail, string $financialYear, int $serial): string
    {
        return $this->docPrefix($tail, $financialYear) . str_pad((string) $serial, 6, '0', STR_PAD_LEFT);
    }

    protected function docPrefix(string $tail, string $financialYear): string
    {
        return $tail . '/' . \App\Services\DocumentNumbering\NumberFormatter::shortYear($financialYear) . '/';
    }

    public function json($method, $uri, array $data = [], array $headers = [], $options = 0)
    {
        if ($this->autoIdempotencyKey && !in_array(strtoupper($method), ['GET', 'HEAD', 'OPTIONS'], true)) {
            $named = collect(array_keys($headers))->contains(
                fn ($key) => strtolower((string) $key) === 'x-idempotency-key'
            );
            if (!$named && !$this->headerNamesInclude('x-idempotency-key')) {
                $headers['X-Idempotency-Key'] = (string) \Illuminate\Support\Str::uuid();
            }
        }

        return parent::json($method, $uri, $data, $headers, $options);
    }

    private function headerNamesInclude(string $name): bool
    {
        foreach (array_keys($this->defaultHeaders) as $key) {
            if (strtolower((string) $key) === $name) {
                return true;
            }
        }

        return false;
    }

    /**
     * G1-SEC: treat till requests in this test as coming from a claimed counter
     * of the store they name (see Tests\Support\FakeCounterGuard). Use this in
     * tests that are not about authentication; it replaces the old
     * withoutMiddleware(AuthenticateDevice::class) + "trust X-Store-Id" pattern.
     */
    protected function actAsClaimedCounterOfRequestedStore(): static
    {
        $this->app->instance(\App\Http\Middleware\AuthenticateDevice::class, new Support\FakeCounterGuard());

        return $this;
    }

    /**
     * G12: a cancellation is only allowed with a grant the server minted. This
     * drives the real verify endpoint so the tests exercise the same token the
     * till would hold, rather than fabricating one.
     */
    protected function grantCancellationToken(\App\Models\Invoice $invoice, array $payload): string
    {
        $response = $this->postJson("/api/invoices/{$invoice->id}/approvals/verify", $payload);

        $response->assertStatus(200);

        $token = (string) $response->json('token');
        $this->assertNotSame('', $token, 'The approval endpoint returned no grant token.');

        return $token;
    }
}
