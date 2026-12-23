import { Suspense } from "react";
import { AmateLoadingScreen } from "@/components/brand-motion/AmateLoadingScreen";
import { WorkspaceShell } from "@/components/workspace/workspace-shell";

export default function AppPage() {
  return <Suspense fallback={<AmateLoadingScreen state="starting" />}><WorkspaceShell /></Suspense>;
}
