import * as React from "react";
import { resolveFieldIdentity } from "@/lib/field-name";

function useNativeFieldId(props: { id?: string }) {
  const fallbackId = React.useId();
  return resolveFieldIdentity({ id: props.id || undefined, fallbackId }).id;
}

export const IdentifiedInput = React.forwardRef<HTMLInputElement, React.ComponentPropsWithoutRef<"input">>(
  function IdentifiedInput(props, ref) {
    const id = useNativeFieldId(props);
    return <input {...props} ref={ref} id={id} data-pos-native-field="input" />;
  },
);

export const IdentifiedSelect = React.forwardRef<HTMLSelectElement, React.ComponentPropsWithoutRef<"select">>(
  function IdentifiedSelect(props, ref) {
    const id = useNativeFieldId(props);
    return <select {...props} ref={ref} id={id} data-pos-native-field="select" />;
  },
);
