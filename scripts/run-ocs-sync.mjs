import { runOcsSync } from "../server/ocs-sync.js";
import { prisma } from "../server/prisma.js";

try {
  const result = await runOcsSync(prisma, "scheduled");
  console.log(JSON.stringify({
    status: result.status,
    total: result.total_ids,
    processed: result.processed,
    updated: result.updated,
    created: result.created,
    warnings: result.errors,
    duplicates_removed: (() => {
      try {
        const duplicates = JSON.parse(result.error_details || "{}").equipment_duplicates;
        return duplicates ? { deleted: duplicates.deleted.length, kept_with_deliveries: duplicates.kept_with_deliveries.length } : undefined;
      } catch {
        return undefined;
      }
    })(),
    auto_assigned: (() => {
      try {
        return (JSON.parse(result.error_details || "{}").auto_assigned || []).length;
      } catch {
        return undefined;
      }
    })(),
    ad_directory: (() => {
      try {
        const items = JSON.parse(result.error_details || "{}").ad_directory || [];
        return { completados: items.length, aplicados: items.filter((item) => item.applied).length };
      } catch {
        return undefined;
      }
    })(),
    lifecycle: (() => {
      try {
        const lifecycle = JSON.parse(result.error_details || "{}").lifecycle || {};
        return lifecycle.skipped ? { skipped: lifecycle.skipped } : lifecycle.counts;
      } catch {
        return undefined;
      }
    })(),
  }, null, 2));
  if (result.status === "failed") process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}

