import { createContext } from "react";
import type { WholesaleWorkspaceData } from "@/lib/wholesale-documents";

// A missing adapter leaves the live route closed. Only the isolated preview
// provides sample records until an authorized document writer is available.
export const WholesalePreview = createContext<WholesaleWorkspaceData | null>(null);
export const PurchaseDescriptionPreview = createContext(false);
