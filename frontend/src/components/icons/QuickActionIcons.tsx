import React from "react";

/**
 * Picture icons for the quick action bar. Flat drawings on a 64 × 64 grid with
 * their own colours, so they are told apart at a glance. Keyed by menu id.
 */
export type QuickActionIconId =
  | "pos"
  | "purchases"
  | "sales_returns"
  | "purchase_returns"
  | "bills"
  | "stock"
  | "expenses"
  | "reports"
  | "masters";

const DRAWINGS: Record<QuickActionIconId, React.ReactNode> = {
  pos: (
    <>
      <path d="M22 6h16v20H22z" fill="#FFFFFF" stroke="#9AA6B8" strokeWidth="1.2"/>
      <path d="M25 11h10M25 15h10M25 19h6" fill="none" stroke="#7C8AA0" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
      <rect x="40" y="12" width="16" height="11" rx="2" fill="#1B2A4A" />
      <rect x="42" y="14" width="12" height="7" rx="1" fill="#8EF0C4" />
      <rect x="46" y="22" width="4" height="6" rx="0" fill="#56657F" />
      <path d="M12 26h40l5 20H7z" fill="#3E6FE0" />
      <path d="M12 26h40l1 4H11z" fill="#6C93F0" />
      <rect x="16" y="33.0" width="5" height="3.6" rx="1" fill="#FFFFFF" />
      <rect x="16" y="38.5" width="5" height="3.6" rx="1" fill="#FFFFFF" />
      <rect x="23" y="33.0" width="5" height="3.6" rx="1" fill="#FFFFFF" />
      <rect x="23" y="38.5" width="5" height="3.6" rx="1" fill="#FFFFFF" />
      <rect x="30" y="33.0" width="5" height="3.6" rx="1" fill="#FFFFFF" />
      <rect x="30" y="38.5" width="5" height="3.6" rx="1" fill="#FFFFFF" />
      <rect x="37" y="33.0" width="5" height="3.6" rx="1" fill="#FFFFFF" />
      <rect x="37" y="38.5" width="5" height="3.6" rx="1" fill="#FFFFFF" />
      <rect x="44" y="33.0" width="5" height="3.6" rx="1" fill="#FFFFFF" />
      <rect x="44" y="38.5" width="5" height="3.6" rx="1" fill="#FFC94D" />
      <rect x="7" y="46" width="50" height="11" rx="2" fill="#2A4FB0" />
      <rect x="25" y="50" width="14" height="3" rx="1.5" fill="#FFC94D" />
    </>
  ),
  purchases: (
    <>
      <rect x="4" y="16" width="34" height="30" rx="3" fill="#F2F5FA" stroke="#8A97AD" strokeWidth="1.2"/>
      <rect x="9" y="28" width="13" height="14" rx="1.5" fill="#D99A55" />
      <rect x="9" y="28" width="13" height="3.64" rx="1.5" fill="#EDB978" />
      <rect x="13.5" y="28" width="4" height="7.0" rx="0" fill="#F7E0B5" />
      <rect x="23" y="32" width="11" height="10" rx="1.5" fill="#D99A55" />
      <rect x="23" y="32" width="11" height="2.6" rx="1.5" fill="#EDB978" />
      <rect x="26.5" y="32" width="4" height="5.0" rx="0" fill="#F7E0B5" />
      <rect x="24" y="21" width="10" height="10" rx="1.5" fill="#D99A55" />
      <rect x="24" y="21" width="10" height="2.6" rx="1.5" fill="#EDB978" />
      <rect x="27.0" y="21" width="4" height="5.0" rx="0" fill="#F7E0B5" />
      <path d="M38 25h12l9 11v10H38z" fill="#F08A24" />
      <path d="M42 28h7l6 8H42z" fill="#BFE3FF" />
      <rect x="4" y="44" width="55" height="5" rx="2" fill="#4A5468" />
      <rect x="55" y="39" width="4" height="4" rx="1" fill="#FFE27A" />
      <circle cx="15" cy="50" r="7" fill="#242B38" />
      <circle cx="15" cy="50" r="3" fill="#C9D1DD" />
      <circle cx="47" cy="50" r="7" fill="#242B38" />
      <circle cx="47" cy="50" r="3" fill="#C9D1DD" />
    </>
  ),
  sales_returns: (
    <>
      <path d="M14 22h34l4 35H10z" fill="#E8527A" />
      <path d="M40 22h8l4 35h-9z" fill="#C93A63" />
      <path d="M23 26v-8a8 8 0 0 1 16 0v8" fill="none" stroke="#8E2343" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
      <circle cx="31" cy="41" r="12" fill="#FFFFFF" />
      <path d="M27 35l-5 5 5 5" fill="none" stroke="#C93A63" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M22 40h12a6 6 0 0 1 0 12h-4" fill="none" stroke="#C93A63" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"/>
    </>
  ),
  purchase_returns: (
    <>
      <path d="M10 30h38v26H10z" fill="#D99A55" />
      <path d="M36 30h12v26H36z" fill="#C2813F" />
      <path d="M10 30 4 22h20l6 8z" fill="#EDB978" />
      <path d="M48 30l8-8H36l-6 8z" fill="#E5AA66" />
      <rect x="16" y="44" width="14" height="7" rx="1" fill="#FFFFFF" />
      <path d="M19 47.5h8" fill="none" stroke="#8A97AD" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M27 30c0-11 8-17 19-17V6l15 11-15 11v-7c-7 0-11 3-11 9z" fill="#E5484D" stroke="#FFFFFF" strokeWidth="2" strokeLinejoin="round"/>
    </>
  ),
  bills: (
    <>
      <rect x="16" y="6" width="30" height="40" rx="3" fill="#C9D6F2" transform="rotate(9 31 26)"/>
      <rect x="11" y="9" width="30" height="42" rx="3" fill="#E4ECFB" transform="rotate(-6 26 30)"/>
      <path d="M12 8h30v46l-5-3-5 3-5-3-5 3-5-3-5 3z" fill="#FFFFFF" stroke="#7C8AA0" strokeWidth="1.4" strokeLinejoin="round"/>
      <rect x="17" y="13" width="14" height="4" rx="1" fill="#3E6FE0" />
      <path d="M17 23h20M17 29h20M17 35h11" fill="none" stroke="#9AA6B8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      <circle cx="45" cy="43" r="14" fill="#FFC94D" />
      <circle cx="45" cy="43" r="10" fill="#FFFFFF" />
      <path d="M45 37v6l5 3" fill="none" stroke="#1B2A4A" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/>
    </>
  ),
  stock: (
    <>
      <rect x="6" y="6" width="4" height="52" rx="1" fill="#56657F" />
      <rect x="54" y="6" width="4" height="52" rx="1" fill="#56657F" />
      <rect x="13" y="13" width="14" height="16" rx="1.5" fill="#D99A55" />
      <rect x="13" y="13" width="14" height="4.16" rx="1.5" fill="#EDB978" />
      <rect x="18.0" y="13" width="4" height="8.0" rx="0" fill="#F7E0B5" />
      <rect x="31" y="17" width="9" height="12" rx="2" fill="#FFFFFF" stroke="#2E9E8F" strokeWidth="1.4"/>
      <rect x="32.5" y="13" width="6" height="4" rx="1" fill="#2E9E8F" />
      <path d="M35.5 20.5v5M33 23h5" fill="none" stroke="#E5484D" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
      <rect x="43" y="11" width="9" height="18" rx="1.5" fill="#6C93F0" />
      <rect x="43" y="17" width="9" height="5" rx="0" fill="#FFFFFF" />
      <rect x="13" y="36" width="11" height="17" rx="1.5" fill="#2E9E8F" />
      <rect x="13" y="42" width="11" height="5" rx="0" fill="#FFFFFF" />
      <rect x="27" y="39" width="13" height="14" rx="1.5" fill="#D99A55" />
      <rect x="27" y="39" width="13" height="3.64" rx="1.5" fill="#EDB978" />
      <rect x="31.5" y="39" width="4" height="7.0" rx="0" fill="#F7E0B5" />
      <rect x="43" y="38" width="8" height="15" rx="3" fill="#C9772E" />
      <rect x="44" y="34" width="6" height="4" rx="1" fill="#FFFFFF" stroke="#8A97AD"/>
      <rect x="43" y="43" width="8" height="5" rx="0" fill="#FFF3DC" />
      <rect x="6" y="29" width="52" height="5" rx="1" fill="#8A97AD" />
      <rect x="6" y="53" width="52" height="5" rx="1" fill="#8A97AD" />
    </>
  ),
  expenses: (
    <>
      <rect x="14" y="8" width="30" height="22" rx="2" fill="#4CB782" transform="rotate(-10 29 19)"/>
      <rect x="22" y="11" width="28" height="22" rx="2" fill="#7BD3A6" transform="rotate(7 36 22)"/>
      <circle cx="36" cy="19" r="5" fill="#D9F5E6" />
      <rect x="7" y="22" width="48" height="34" rx="6" fill="#8B5A36" />
      <rect x="7" y="22" width="48" height="9" rx="4" fill="#A87048" />
      <path d="M12 36v15h26" fill="none" stroke="#D8B08C" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"/>
      <rect x="38" y="32" width="20" height="15" rx="5" fill="#6E4327" />
      <circle cx="45" cy="39.5" r="3.5" fill="#FFC94D" />
      <circle cx="51" cy="52" r="8" fill="#FFC94D" stroke="#C8901A" strokeWidth="2"/>
      <path d="M48 48.5h6M48 51.5h6M49 48.5c5 0 5 6 0 6l4 3" fill="none" stroke="#8A5600" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
    </>
  ),
  reports: (
    <>
      <rect x="10" y="9" width="44" height="48" rx="4" fill="#C98A4B" />
      <rect x="14" y="14" width="36" height="39" rx="2" fill="#FFFFFF" />
      <rect x="23" y="5" width="18" height="10" rx="3" fill="#56657F" />
      <circle cx="32" cy="9" r="2" fill="#C9D1DD" />
      <rect x="19" y="34" width="6" height="13" rx="1" fill="#3E6FE0" />
      <rect x="28" y="27" width="6" height="20" rx="1" fill="#2E9E8F" />
      <rect x="37" y="22" width="6" height="25" rx="1" fill="#F08A24" />
      <path d="M17 48h30" fill="none" stroke="#56657F" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M19 27l9-7 5 2 10-5" fill="none" stroke="#E5484D" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/>
      <circle cx="43" cy="17" r="2.4" fill="#E5484D" />
    </>
  ),
  masters: (
    <>
      <rect x="10" y="6" width="44" height="52" rx="4" fill="#56657F" />
      <rect x="14" y="10" width="36" height="14" rx="2" fill="#8A97AD" />
      <rect x="26" y="15" width="12" height="4" rx="2" fill="#F2F5FA" />
      <path d="M17 36V27h10l3 3h4v6z" fill="#FFC94D" />
      <path d="M26 36v-7h11l3 3h7v4z" fill="#4CB782" />
      <rect x="8" y="34" width="48" height="14" rx="2" fill="#3E6FE0" />
      <rect x="26" y="39" width="12" height="4" rx="2" fill="#FFFFFF" />
      <rect x="14" y="51" width="36" height="4" rx="1.5" fill="#8A97AD" />
    </>
  ),
};

export const QuickActionIcon: React.FC<{ id: QuickActionIconId; className?: string }> = ({ id, className }) => (
  <svg viewBox="0 0 64 64" className={className} aria-hidden="true" focusable="false">
    <ellipse cx="32" cy="58" rx="27" ry="3.5" fill="#000" opacity="0.10" />
    {DRAWINGS[id]}
  </svg>
);
