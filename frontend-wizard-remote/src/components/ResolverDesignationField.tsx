import React from 'react';

const STELLAR_ANY_ADDRESS_REGEX = /^[GC][A-Z2-7]{55}$/;

export interface ResolverDesignationFieldProps {
  value: string;
  onChange: (next: string) => void;
  buyerAddress?: string;
  sellerAddress?: string;
  disabled?: boolean;
}

export function validateDesignatedResolver(
  resolverAddress: string,
  buyerAddress?: string,
  sellerAddress?: string,
): string | null {
  const trimmed = resolverAddress.trim().toUpperCase();
  if (!trimmed) return null; // Optional unless dispute resolver is configured
  if (!STELLAR_ANY_ADDRESS_REGEX.test(trimmed)) {
    return 'Resolver must be a valid 56-character Stellar G... or C... address.';
  }
  if (buyerAddress && trimmed === buyerAddress.trim().toUpperCase()) {
    return 'Buyer cannot be designated as the dispute resolver.';
  }
  if (sellerAddress && trimmed === sellerAddress.trim().toUpperCase()) {
    return 'Seller cannot be designated as the dispute resolver.';
  }
  return null;
}

export const ResolverDesignationField: React.FC<ResolverDesignationFieldProps> = ({
  value,
  onChange,
  buyerAddress,
  sellerAddress,
  disabled = false,
}) => {
  const validationError = validateDesignatedResolver(value, buyerAddress, sellerAddress);

  return (
    <div className="space-y-1.5">
      <label
        htmlFor="wizard-resolver-address"
        className="block text-xs font-semibold text-slate-700"
      >
        Designated Dispute Resolver (Optional)
      </label>
      <input
        id="wizard-resolver-address"
        type="text"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        placeholder="G... or C... neutral resolver address"
        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 disabled:bg-slate-100"
      />
      {validationError ? (
        <p className="text-xs font-medium text-red-600">{validationError}</p>
      ) : (
        <p className="text-xs text-slate-500">
          Only this neutral address can review evidence and sign split/refund resolutions if a
          dispute is opened.
        </p>
      )}
    </div>
  );
};

export default ResolverDesignationField;
