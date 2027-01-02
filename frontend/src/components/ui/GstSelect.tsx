import React from "react";
import { gstOptions } from "../../lib/gstSlabs";

type Props = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "value" | "onChange"> & {
  value: number | string;
  onChange: (rate: number) => void;
};

export const GstSelect = React.forwardRef<HTMLSelectElement, Props>(({ value, onChange, ...rest }, ref) => (
  <select ref={ref} {...rest} value={String(value)} onChange={(e) => onChange(Number(e.target.value))}>
    {gstOptions(value).map((rate) => (
      <option key={rate} value={String(rate)}>
        {rate}%
      </option>
    ))}
  </select>
));
GstSelect.displayName = "GstSelect";
