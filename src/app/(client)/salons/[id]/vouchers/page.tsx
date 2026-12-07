"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { VoucherOrderForm } from "@/components/vouchers/voucher-order-form";

/** Strona „Kup bon” salonu: formularz zamówienia bonu podarunkowego (PR bony 1b-ii). */
export default function SalonVouchersPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="container mx-auto max-w-2xl p-4 sm:p-6">
      <Button variant="ghost" size="sm" asChild className="mb-2">
        <Link href={`/salons/${id}`}>
          <ArrowLeft aria-hidden="true" />
          Wróć do salonu
        </Link>
      </Button>
      <h1 className="mb-6 text-2xl font-bold">Bon podarunkowy</h1>
      <VoucherOrderForm salonId={id} />
    </div>
  );
}
