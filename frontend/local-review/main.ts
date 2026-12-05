import { Component, isDevMode, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { PortalShellComponent } from '../src/app/portal/layout/portal-shell.component';
import { AdminPortalPageComponent } from '../src/app/portal/pages/admin/admin-portal-page.component';
import { CoachPortalPageComponent } from '../src/app/portal/pages/coach/coach-portal-page.component';
import { StudentPortalPageComponent } from '../src/app/portal/pages/student/student-portal-page.component';
import { CommunityPortalPageComponent } from '../src/app/portal/pages/community/community-portal-page.component';
import { PortalEmptyStateComponent } from '../src/app/portal/components/portal-empty-state.component';
import { PortalErrorStateComponent } from '../src/app/portal/components/portal-error-state.component';
import { PortalLoadingStateComponent } from '../src/app/portal/components/portal-loading-state.component';
@Component({
  selector: 'app-local-review',
  standalone: true,
  imports: [
    PortalShellComponent,
    AdminPortalPageComponent,
    CoachPortalPageComponent,
    StudentPortalPageComponent,
    CommunityPortalPageComponent,
    PortalEmptyStateComponent,
    PortalErrorStateComponent,
    PortalLoadingStateComponent,
  ],
  template: ` <div
      class="border-b border-adr-gold bg-adr-gold px-4 py-3 text-center text-sm font-black text-adr-black"
    >
      MODO DEMOSTRACIÓN — DATOS SINTÉTICOS
    </div>
    <app-portal-shell>
      <section
        aria-label="Visor local de componentes"
        class="mb-8 rounded-xl border border-adr-gold/40 bg-adr-deep p-5"
      >
        <p class="text-lg font-black text-adr-white">ADR Cross · revisión visual local</p>
        <p class="mt-2 text-sm leading-6 text-white/75">
          Seleccionar una vista solo cambia los componentes mostrados. No inicia sesión, no concede
          permisos y no consulta el backend. Las tarjetas son presentaciones planificadas.
        </p>
        <nav class="mt-4 flex flex-wrap gap-2" aria-label="Vistas de demostración">
          @for (view of views; track view.id) {
            <button
              type="button"
              (click)="selected.set(view.id)"
              [attr.aria-pressed]="selected() === view.id"
              class="min-h-11 rounded-md border border-adr-gold/50 px-4 py-2 text-sm font-bold hover:bg-adr-olive"
              [class.bg-adr-olive]="selected() === view.id"
            >
              {{ view.label }}
            </button>
          }
        </nav>
        <div class="mt-4 flex flex-wrap gap-4 text-sm">
          <a href="http://127.0.0.1:4200/" class="text-adr-gold underline">Abrir web pública</a
          ><a href="http://127.0.0.1:4400/" class="text-adr-gold underline"
            >Ver reporte estático del runner</a
          >
        </div>
      </section>
      @switch (selected()) {
        @case ('admin') {
          <app-admin-portal-page />
        }
        @case ('coach') {
          <app-coach-portal-page />
        }
        @case ('student') {
          <app-student-portal-page />
        }
        @case ('community') {
          <app-community-portal-page />
        }
        @default {
          <section class="grid gap-6">
            <h1 class="text-3xl font-black">Estados de interfaz · ejemplos visuales</h1>
            <app-portal-empty-state /><app-portal-error-state /><app-portal-loading-state />
          </section>
        }
      }
    </app-portal-shell>`,
})
class LocalReview {
  readonly selected = signal('admin');
  readonly views = [
    { id: 'admin', label: 'Administrador' },
    { id: 'coach', label: 'Profesor' },
    { id: 'student', label: 'Alumno' },
    { id: 'community', label: 'Community Manager' },
    { id: 'states', label: 'Estados de interfaz' },
  ];
}
if (
  !isDevMode() ||
  !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) ||
  location.port !== '4300'
)
  throw new Error('El visor solo está disponible en desarrollo local en el puerto 4300.');
bootstrapApplication(LocalReview).catch(() => {
  document.body.textContent = 'No se pudo iniciar el visor local.';
});
