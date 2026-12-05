<?php

namespace Tests\Unit\Numbering;

use App\Exceptions\BusinessRuleException;
use App\Services\DocumentNumbering\NumberFormatter;
use Tests\TestCase;

/** DOC-005: rendering and the 16-character ceiling. */
class NumberFormatterTest extends TestCase
{
    public function test_renders_prefix_and_zero_padded_serial(): void
    {
        $formatter = new NumberFormatter();

        $this->assertSame('INV/2026-27/0001', $formatter->render('INV/2026-27/', 1, 4, true));
        $this->assertSame('INV/2026-27/1234', $formatter->render('INV/2026-27/', 1234, 4, true));
    }

    public function test_no_padding_keeps_the_plain_serial(): void
    {
        $formatter = new NumberFormatter();

        $this->assertSame('INV/2026-27/1', $formatter->render('INV/2026-27/', 1, 4, false));
    }

    public function test_a_serial_past_its_padding_keeps_every_digit(): void
    {
        $formatter = new NumberFormatter();

        $this->assertSame('INV/2026-27/12345', $formatter->render('INV/2026-27/', 12345, 4, true));
    }

    public function test_exactly_sixteen_characters_is_allowed(): void
    {
        $formatter = new NumberFormatter();
        $number = $formatter->render('INV/2026-27/', 1, 4, true);

        $this->assertSame(16, strlen($number));
        $formatter->assertLength($number);
        $this->assertTrue(true);
    }

    public function test_seventeen_characters_is_refused_with_the_doc_code(): void
    {
        $formatter = new NumberFormatter();

        try {
            $formatter->assertLength('INV/2026-27/00011');
            $this->fail('A 17-character number should have been refused.');
        } catch (BusinessRuleException $e) {
            $this->assertSame('NUMBER_FORMAT_EXCEEDS_LIMIT', $e->errorCode);
            $this->assertSame('DOC-005', $e->rule);
            $this->assertSame(17, $e->context['length']);
            $this->assertSame(16, $e->context['max']);
        }
    }

    public function test_preview_replaces_the_year_and_reports_fit(): void
    {
        $formatter = new NumberFormatter();

        $fits = $formatter->preview('INV/{FY}/', '2026-27', 6, true, 1);
        $this->assertSame('INV/2627/000001', $fits['number']);
        $this->assertTrue($fits['fits']);

        $doesNotFit = $formatter->preview('LONG-PREFIX-{FY}-', '2026-27', 6, true, 1);
        $this->assertFalse($doesNotFit['fits']);
    }

    /** Q12 (CR 2026-12-05): {FY} is the compact year, {FY_LONG} the long one. */
    public function test_the_year_tokens_render_short_and_long(): void
    {
        $formatter = new NumberFormatter();

        $this->assertSame('INV/2526/', $formatter->renderPrefix('INV/{FY}/', '2025-26'));
        $this->assertSame('INV/2025-26/', $formatter->renderPrefix('INV/{FY_LONG}/', '2025-26'));
        $this->assertSame('CASH-', $formatter->renderPrefix('CASH-', '2025-26'));
        $this->assertSame('9900', NumberFormatter::shortYear('2099-00'));
    }

    /** Q12: the default shape keeps every serial a store can reach inside 16 characters. */
    public function test_the_default_shape_fits_a_million_documents(): void
    {
        $formatter = new NumberFormatter();
        $prefix = $formatter->renderPrefix('PRN/{FY}/', '2026-27');

        $largest = $formatter->render($prefix, 999999, 6, true);
        $this->assertSame('PRN/2627/999999', $largest);
        $formatter->assertLength($largest);
        $this->assertSame(15, strlen($largest));
    }
}
