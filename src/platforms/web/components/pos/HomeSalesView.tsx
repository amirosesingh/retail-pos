import { lazy, Suspense, type ComponentProps, type ReactNode } from "react";

const ManagementSales = lazy(() => import("./ManagementSales"));

export function HomeSalesView({
  children,
  ...props
}: ComponentProps<typeof ManagementSales> & { children: ReactNode }) {
  if (!props.view.staff || props.view.mode === "all") return children;
  return (
    <Suspense fallback={<p role="status">Preparing filtered sales…</p>}>
      <ManagementSales
        key={JSON.stringify([
          props.view.staff,
          props.view.mode,
          props.period,
          props.locations.map((s) => s.id),
        ])}
        {...props}
      />
    </Suspense>
  );
}
