export const Skeleton = ({ className = "" }) => (
  <div className={`animate-pulse rounded bg-gray-200 ${className}`} aria-hidden="true" />
);

export const ErrorBox = ({ error, children }) => (
  <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
    {children ?? error?.message ?? "Something went wrong"}
  </div>
);

export const Empty = ({ children }) => (
  <div className="rounded-md border border-dashed border-gray-300 p-8 text-center text-sm text-gray-500">
    {children}
  </div>
);
