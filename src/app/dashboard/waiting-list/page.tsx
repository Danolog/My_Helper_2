"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  Clock,
  Bell,
  Check,
  X,
  Trash2,
  Plus,
  ArrowLeft,
  Users,
  Scissors,
  User,
  CalendarDays,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { ModuleGate } from "@/components/dashboard/module-gate";
import { ListSkeleton } from "@/components/skeletons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { mutationFetch } from "@/lib/api-client";

const ANY_OPTION = "any";
const CLIENT_REQUEST_CONFIRM_LABEL =
  "Klient sam poprosił o zapis na listę oczekujących i o wiadomość o zwolnionym terminie.";
const CLIENT_REQUEST_CONFIRM_MESSAGE =
  "Potwierdź, że klient sam poprosił o zapis na listę oczekujących.";

interface WaitingListEntry {
  id: string;
  salonId: string;
  clientId: string;
  clientName: string | null;
  clientPhone: string | null;
  clientEmail: string | null;
  serviceId: string | null;
  serviceName: string | null;
  preferredEmployeeId: string | null;
  preferredEmployeeName: string | null;
  preferredDate: string | null;
  notifiedAt: string | null;
  accepted: boolean | null;
  createdAt: string;
}

interface ClientOption {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
}

interface ServiceOption {
  id: string;
  name: string;
}

interface EmployeeOption {
  id: string;
  firstName: string;
  lastName: string;
}

function getStatusBadge(entry: WaitingListEntry) {
  if (entry.accepted === true) {
    return <Badge className="bg-success text-success-foreground hover:bg-success">Zaakceptowane</Badge>;
  }
  if (entry.accepted === false) {
    return <Badge variant="destructive">Odrzucone</Badge>;
  }
  if (entry.notifiedAt) {
    return <Badge className="bg-warning text-warning-foreground hover:bg-warning">Powiadomiony</Badge>;
  }
  return <Badge variant="secondary">Oczekuje</Badge>;
}

export default function WaitingListPage() {
  return (
    <ModuleGate module="waitingList">
      <WaitingListPageInner />
    </ModuleGate>
  );
}

function WaitingListPageInner() {
  const [entries, setEntries] = useState<WaitingListEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("all");
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [services, setServices] = useState<ServiceOption[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [selectedClientId, setSelectedClientId] = useState("");
  const [selectedServiceId, setSelectedServiceId] = useState("");
  const [selectedEmployeeId, setSelectedEmployeeId] = useState("");
  const [preferredDate, setPreferredDate] = useState("");
  const [clientRequestConfirmed, setClientRequestConfirmed] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const fetchEntries = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (statusFilter !== "all") params.set("status", statusFilter);
      const res = await fetch(`/api/waiting-list?${params.toString()}`);
      const data = await res.json();
      if (data.success) {
        setEntries(data.data || []);
      }
    } catch {
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  const fetchOptions = useCallback(async () => {
    try {
      const [clientsRes, servicesRes, employeesRes] = await Promise.all([
        fetch("/api/clients"),
        fetch("/api/services"),
        fetch("/api/employees"),
      ]);
      const [clientsData, servicesData, employeesData] = await Promise.all([
        clientsRes.json(),
        servicesRes.json(),
        employeesRes.json(),
      ]);
      if (clientsData.success) setClients(clientsData.data || []);
      if (servicesData.success) setServices(servicesData.data || []);
      if (employeesData.success) setEmployees(employeesData.data || []);
    } catch {
    }
  }, []);

  useEffect(() => {
    fetchEntries();
  }, [fetchEntries]);

  useEffect(() => {
    fetchOptions();
  }, [fetchOptions]);

  const resetAddForm = () => {
    setSelectedClientId("");
    setSelectedServiceId("");
    setSelectedEmployeeId("");
    setPreferredDate("");
    setClientRequestConfirmed(false);
    setConfirmError(null);
  };

  // Zamknięcie okna bez wysłania (Anuluj, Escape, krzyżyk) czyści formularz
  const handleAddDialogOpenChange = (open: boolean) => {
    setAddDialogOpen(open);
    if (!open) resetAddForm();
  };

  const handleAdd = async () => {
    if (!selectedClientId) {
      toast.error("Wybierz klienta");
      return;
    }
    if (!clientRequestConfirmed) {
      setConfirmError(CLIENT_REQUEST_CONFIRM_MESSAGE);
      return;
    }
    setSubmitting(true);
    try {
      const body: Record<string, string | boolean> = {
        clientId: selectedClientId,
        clientRequestConfirmed: true,
      };
      // Pozycja „Dowolna…/Dowolny…” oznacza brak preferencji — pole pomijane
      if (selectedServiceId && selectedServiceId !== ANY_OPTION) {
        body.serviceId = selectedServiceId;
      }
      if (selectedEmployeeId && selectedEmployeeId !== ANY_OPTION) {
        body.preferredEmployeeId = selectedEmployeeId;
      }
      if (preferredDate) body.preferredDate = new Date(preferredDate).toISOString();

      const res = await mutationFetch("/api/waiting-list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (data.success) {
        toast.success("Dodano do listy oczekujacych");
        setAddDialogOpen(false);
        resetAddForm();
        fetchEntries();
      } else if (data.details?.clientRequestConfirmed) {
        setConfirmError(String(data.details.clientRequestConfirmed));
      } else {
        toast.error(data.error || "Błąd podczas dodawania");
      }
    } catch {
      toast.error("Błąd połączenia");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await mutationFetch(`/api/waiting-list/${id}`, { method: "DELETE" });
      const data = await res.json();
      if (data.success) {
        toast.success("Usunięto z listy oczekujących");
        fetchEntries();
      } else {
        toast.error(data.error || "Błąd podczas usuwania");
      }
    } catch {
      toast.error("Błąd połączenia");
    }
  };

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString("pl-PL", {
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <div className="container mx-auto p-6">
      <div className="flex items-center gap-4 mb-6">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/dashboard">
            <ArrowLeft className="w-5 h-5" />
          </Link>
        </Button>
        <h1 className="text-3xl font-bold">Lista oczekujacych</h1>
      </div>

      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[180px]">
              <SelectValue placeholder="Filtruj status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Wszystkie</SelectItem>
              <SelectItem value="pending">Oczekujace</SelectItem>
              <SelectItem value="notified">Powiadomione</SelectItem>
              <SelectItem value="accepted">Zaakceptowane</SelectItem>
              <SelectItem value="declined">Odrzucone</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" size="icon" onClick={() => fetchEntries()}>
            <RefreshCw className="w-4 h-4" />
          </Button>
        </div>

        <Dialog open={addDialogOpen} onOpenChange={handleAddDialogOpenChange}>
          <DialogTrigger asChild>
            <Button>
              <Plus className="w-4 h-4 mr-2" />
              Dodaj do listy
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Dodaj klienta do listy oczekujacych</DialogTitle>
              <DialogDescription>
                Gdy zwolni się pasujący termin, klient może dostać SMS na numer z kartoteki. SMS-y nie wychodzą między 21:00 a 8:00.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>Klient *</Label>
                <Select value={selectedClientId} onValueChange={setSelectedClientId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Wybierz klienta" />
                  </SelectTrigger>
                  <SelectContent>
                    {clients.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.firstName} {c.lastName} {c.phone ? `(${c.phone})` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Usługa (opcjonalnie)</Label>
                <Select value={selectedServiceId} onValueChange={setSelectedServiceId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Dowolna usługa" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">Dowolna usługa</SelectItem>
                    {services.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Preferowany pracownik (opcjonalnie)</Label>
                <Select value={selectedEmployeeId} onValueChange={setSelectedEmployeeId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Dowolny pracownik" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">Dowolny pracownik</SelectItem>
                    {employees.map((e) => (
                      <SelectItem key={e.id} value={e.id}>
                        {e.firstName} {e.lastName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Preferowana data (opcjonalnie)</Label>
                <Input
                  type="datetime-local"
                  value={preferredDate}
                  onChange={(e) => setPreferredDate(e.target.value)}
                />
              </div>
              <div>
                <div className="flex items-start gap-3">
                  <Checkbox
                    id="waiting-list-client-request-confirmed"
                    className="mt-0.5"
                    checked={clientRequestConfirmed}
                    onCheckedChange={(checked) => {
                      setClientRequestConfirmed(checked);
                      if (checked) setConfirmError(null);
                    }}
                    aria-invalid={confirmError ? true : undefined}
                    aria-describedby={
                      confirmError ? "waiting-list-client-request-confirmed-error" : undefined
                    }
                  />
                  <Label
                    htmlFor="waiting-list-client-request-confirmed"
                    className="leading-snug font-normal"
                  >
                    {CLIENT_REQUEST_CONFIRM_LABEL}
                  </Label>
                </div>
                {confirmError && (
                  <p
                    id="waiting-list-client-request-confirmed-error"
                    role="alert"
                    className="mt-2 text-sm text-destructive"
                  >
                    {confirmError}
                  </p>
                )}
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => handleAddDialogOpenChange(false)}>
                Anuluj
              </Button>
              <Button onClick={handleAdd} disabled={submitting}>
                {submitting && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                Dodaj
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {loading ? (
        <ListSkeleton label="Ładowanie listy oczekujących…" />
      ) : entries.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            <Clock className="w-12 h-12 mx-auto mb-4 opacity-50" />
            <p className="text-lg font-medium">Brak wpisow na liscie oczekujacych</p>
            <p className="text-sm mt-1">
              Klienci mogą dodać się do listy oczekujących, gdy brak wolnych terminów.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {entries.map((entry) => (
            <Card key={entry.id}>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base font-medium flex items-center gap-2">
                    <User className="w-4 h-4" />
                    {entry.clientName || "Nieznany klient"}
                  </CardTitle>
                  <div className="flex items-center gap-2">
                    {getStatusBadge(entry)}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-destructive hover:text-destructive"
                      onClick={() => handleDelete(entry.id)}
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                  {entry.serviceName && (
                    <div className="flex items-center gap-1.5 text-muted-foreground">
                      <Scissors className="w-3.5 h-3.5" />
                      <span>{entry.serviceName}</span>
                    </div>
                  )}
                  {entry.preferredEmployeeName && (
                    <div className="flex items-center gap-1.5 text-muted-foreground">
                      <Users className="w-3.5 h-3.5" />
                      <span>{entry.preferredEmployeeName}</span>
                    </div>
                  )}
                  {entry.preferredDate && (
                    <div className="flex items-center gap-1.5 text-muted-foreground">
                      <CalendarDays className="w-3.5 h-3.5" />
                      <span>{formatDate(entry.preferredDate)}</span>
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 text-muted-foreground">
                    <Clock className="w-3.5 h-3.5" />
                    <span>Dodano: {formatDate(entry.createdAt)}</span>
                  </div>
                </div>
                {entry.clientPhone && (
                  <div className="mt-2 text-xs text-muted-foreground">
                    Tel: {entry.clientPhone}
                    {entry.clientEmail && ` | Email: ${entry.clientEmail}`}
                  </div>
                )}
                {entry.notifiedAt && (
                  <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Bell className="w-3 h-3" />
                    Powiadomiono: {formatDate(entry.notifiedAt)}
                    {entry.accepted === true && (
                      <span className="flex items-center gap-1 text-success ml-2">
                        <Check className="w-3 h-3" /> Zaakceptowane
                      </span>
                    )}
                    {entry.accepted === false && (
                      <span className="flex items-center gap-1 text-destructive ml-2">
                        <X className="w-3 h-3" /> Odrzucone
                      </span>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <div className="mt-4 text-sm text-muted-foreground text-center">
        Łączna liczba wpisów: {entries.length}
      </div>
    </div>
  );
}
