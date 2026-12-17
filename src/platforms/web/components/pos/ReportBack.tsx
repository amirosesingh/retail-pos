import { Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import "./reports.css";

export function ReportBack() {
  return <Link to="/reports" aria-label="Back to reports" title="Back to reports" className="report-back">
    <ChevronLeft className="size-4" aria-hidden />
  </Link>;
}
