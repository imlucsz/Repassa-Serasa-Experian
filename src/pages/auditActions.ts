import {
  BookCheck, BookOpen, Building2, CalendarClock, ClipboardList,
  KeyRound, LogIn, LogOut, PackageCheck, ShieldCheck, UserRound,
  UsersRound, type LucideIcon,
} from 'lucide-react';

interface AuditAction {
  code: string;
  label: string;
  icon: LucideIcon;
}

// The API accepts exact event codes and namespace prefixes ending in a period.
export const auditGroups = [
  { prefix: 'auth.', label: 'Acesso e contas' },
  { prefix: 'institution.', label: 'Cadastro institucional' },
  { prefix: 'material.', label: 'Doações' },
  { prefix: 'reservation.', label: 'Reservas e retiradas' },
  { prefix: 'admin.', label: 'Administração' },
];

export const auditActions: AuditAction[] = [
  { code: 'auth.login', label: 'Entrada na plataforma', icon: LogIn },
  { code: 'auth.logout', label: 'Saída da plataforma', icon: LogOut },
  { code: 'auth.register', label: 'Conta criada', icon: UserRound },
  { code: 'auth.refresh_reuse', label: 'Reutilização de sessão detectada', icon: ShieldCheck },
  { code: 'institution.register', label: 'Instituição cadastrada', icon: Building2 },
  { code: 'material.donate', label: 'Doação cadastrada', icon: BookOpen },
  { code: 'material.donation_cancel', label: 'Doação cancelada', icon: BookOpen },
  { code: 'material.receive', label: 'Doação recebida', icon: PackageCheck },
  { code: 'material.edit', label: 'Material atualizado', icon: BookCheck },
  { code: 'material.reject', label: 'Doação recusada', icon: BookOpen },
  { code: 'reservation.create', label: 'Reserva realizada', icon: BookCheck },
  { code: 'reservation.cancel', label: 'Reserva cancelada', icon: BookOpen },
  { code: 'reservation.expire', label: 'Reserva expirada', icon: CalendarClock },
  { code: 'reservation.pickup', label: 'Retirada confirmada', icon: PackageCheck },
  { code: 'admin.institution_approve', label: 'Instituição aprovada', icon: Building2 },
  { code: 'admin.institution_edit', label: 'Perfil da instituição atualizado', icon: Building2 },
  { code: 'admin.institution_reject', label: 'Instituição recusada', icon: Building2 },
  { code: 'admin.institution_activate', label: 'Instituição reativada', icon: Building2 },
  { code: 'admin.institution_deactivate', label: 'Instituição suspensa', icon: Building2 },
  { code: 'admin.membership_assign', label: 'Membro vinculado', icon: UsersRound },
  { code: 'admin.membership_revoke', label: 'Membro desvinculado', icon: UsersRound },
  { code: 'admin.user_role', label: 'Função de usuário alterada', icon: UserRound },
  { code: 'admin.user_activate', label: 'Usuário reativado', icon: UserRound },
  { code: 'admin.user_deactivate', label: 'Usuário desativado', icon: UserRound },
  { code: 'admin.password_reset', label: 'Senha redefinida', icon: KeyRound },
  { code: 'admin.provision', label: 'Acesso administrativo concedido', icon: ShieldCheck },
];

const byCode = new Map(auditActions.map((action) => [action.code, action]));
export const unknownAuditAction = { label: 'Evento sem classificação', icon: ClipboardList };

export function auditAction(code: string) {
  return byCode.get(code) ?? unknownAuditAction;
}

export function auditFilterLabel(code: string) {
  return byCode.get(code)?.label ?? auditGroups.find((group) => group.prefix === code)?.label ?? code;
}
