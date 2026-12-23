import {
  EmailAuthProvider,
  GoogleAuthProvider,
  addDoc,
  auth,
  collection,
  collectionGroup,
  createUserWithEmailAndPassword,
  db,
  deleteDoc,
  deleteToken,
  doc,
  getDoc,
  getDocs,
  getMessaging,
  getToken,
  isSupported,
  increment,
  limit,
  linkWithCredential,
  onAuthStateChanged,
  onMessage,
  onSnapshot,
  orderBy,
  provider,
  query,
  reauthenticateWithPopup,
  reauthenticateWithCredential,
  runTransaction,
  sendPasswordResetEmail,
  serverTimestamp,
  setDoc,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  firebaseVapidKey,
  googleCalendarOAuthClientId,
  updatePassword,
  updateProfile,
  updateDoc,
  where,
  writeBatch
} from "./firebase.js";
import {
  acceptedSelectionProposalRound,
  displayedFinalDates,
  isFinalSelectionDate,
  isVoteDateAllowed as isDateAllowedForVoting,
  selectionProposalOutcome
} from "./selection-dates.mjs";
import { initialPeriodDeadline } from "./calendar-periods.mjs";

    const $ = selector => document.querySelector(selector);
    const googleSignInButton = document.querySelector("#google-sign-in");
    const originalGoogleButtonMarkup = googleSignInButton.innerHTML;
    googleSignInButton.addEventListener("click", signIn);
    let qrLibraryPromise = null;
    let calendarDrawScheduled = false;
    let actionDialogResolve = null;
    let globalNoticeTimeout = null;
    let notificationSettingsDirty = false;
    let googleIdentityPromise = null;
    const monthFormatter = new Intl.DateTimeFormat("es-ES", { month: "long", year: "numeric", timeZone: "UTC" });
    const fullDateFormatter = new Intl.DateTimeFormat("es-ES", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    const shortDateFormatter = new Intl.DateTimeFormat("es-ES", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
    const state = {
      user: null, calendars: [], selectedCalendarId: "", calendar: null, role: "",
      userSettings: {}, userNotifications: [], userSettingsUnsubscribe: null, userNotificationsUnsubscribe: null, linkRequestUnsubscribe: null, pushMessageUnsubscribe: null,
      googleCalendarAccessToken: "", googleCalendarAccessTokenExpiresAt: 0, googleCalendarError: "",
      googleCalendarRoundUnsubscribers: [], googleCalendarSubscriptionKey: "", googleCalendarSyncTimer: null,
      googleCalendarSyncPromise: null, googleCalendarSessionGeneration: 0,
      members: [], requests: [], invites: [], availability: [], participation: [], dayNotes: [],
      extraDates: [], selectedDate: "", unsubscribe: [], monthUnsubscribe: [], monthId: "", availabilitySignature: "",
      rounds: [], round: null, reopenRequests: [], selectionHistory: [],
      provisionalAvailability: [], pendingRoundSpec: null,
      calendarChatUnsubscribe: null, featuredChatUnsubscribe: null, directChatUnsubscribe: null,
      attachmentUnsubscribe: null, chatMessages: [], featuredChatMessages: [], directMessages: [], attachments: [],
      datePolicyMigrationPromises: new Map(),
      deletingCalendarIds: new Set(), authMode: "signin"
    };
    const DEFAULT_NOTIFICATION_PREFERENCES = {
      channels: { email: true, inApp: true, push: false },
      events: {
        roundStarted: true, roundResults: true, dateChanges: true, accessRequests: true,
        requestDecisions: true, reopenRequests: true
      }
    };

    function utcMonthStart(now = new Date()) {
      return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    }

    function monthId(date = utcMonthStart()) {
      return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    }

    function eventLabel(calendar) {
      const labels = {
        roleplaying: "Juegos de rol", meal: "Comer / cenar", running: "Correr / deporte",
        bowling: "Bolera", plans: "Planes varios"
      };
      return calendar.eventType === "custom"
        ? calendar.eventName || "Personalizado"
        : labels[calendar.eventType] || "Quedada";
    }

    function dateRange(startDate, endDate) {
      const start = parseDate(startDate);
      const end = parseDate(endDate);
      return startDate === endDate
        ? fullDateFormatter.format(start)
        : `${shortDateFormatter.format(start)} – ${fullDateFormatter.format(end)}`;
    }

    function periodSpec(calendar, startDate = dateKey(new Date())) {
      const start = parseDate(startDate);
      const recurrence = calendar.recurrence || "monthly";
      if (recurrence === "monthly") {
        const cycleDay = Math.max(1, Math.min(31, Number(calendar.monthlyCycleDay || 1)));
        const clampDay = (year, month, day) => {
          const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
          return new Date(Date.UTC(year, month, Math.min(day, lastDay)));
        };
        let monthStart = clampDay(start.getUTCFullYear(), start.getUTCMonth(), cycleDay);
        if (start < monthStart) {
          monthStart = clampDay(start.getUTCFullYear(), start.getUTCMonth() - 1, cycleDay);
        }
        const nextStart = clampDay(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, cycleDay);
        const end = new Date(nextStart);
        end.setUTCDate(end.getUTCDate() - 1);
        const rangeStart = new Date(monthStart);
        rangeStart.setUTCDate(rangeStart.getUTCDate() - Number(calendar.previousDays || 0));
        end.setUTCDate(end.getUTCDate() + Number(calendar.nextDays || 0));
        const roundId = `monthly_${monthId(monthStart)}`;
        return {
          roundId, periodStartDate: dateKey(monthStart),
          startDate: dateKey(rangeStart), endDate: dateKey(end), recurrence
        };
      }
      if (recurrence === "weekly") {
        const anchor = Number(calendar.weeklyCycleWeekday ?? 1);
        const monday = new Date(start);
        monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() - anchor + 7) % 7));
        const end = new Date(monday);
        end.setUTCDate(end.getUTCDate() + 6);
        return { roundId: `weekly_${dateKey(monday)}`, periodStartDate: dateKey(monday), startDate: dateKey(monday), endDate: dateKey(end), recurrence };
      }
      if (recurrence === "custom" && Array.isArray(calendar.customDates) && calendar.customDates.length) {
        const dates = [...calendar.customDates].sort();
        return {
          roundId: `custom_${dates[0]}`, periodStartDate: dates[0],
          startDate: dates[0], endDate: dates[dates.length - 1], recurrence
        };
      }
      const duration = recurrence === "once" ? 1 : Math.max(1, Number(calendar.periodDays || 30));
      const end = new Date(start);
      end.setUTCDate(end.getUTCDate() + duration - 1);
      return {
        roundId: `${recurrence}_${dateKey(start)}`, periodStartDate: dateKey(start),
        startDate: dateKey(start), endDate: dateKey(end), recurrence
      };
    }

    function defaultDeadline(startDate, endDate, recurrence, periodStartDate = startDate) {
      const start = parseDate(periodStartDate);
      const end = parseDate(endDate);
      if (recurrence === "monthly") {
        const deadline = new Date(end);
        deadline.setUTCDate(deadline.getUTCDate() - 5);
        deadline.setUTCHours(23, 59, 0, 0);
        return deadline;
      }
      if (recurrence === "weekly") {
        const deadline = new Date(end);
        deadline.setUTCDate(deadline.getUTCDate() - 1);
        deadline.setUTCHours(23, 59, 0, 0);
        return deadline;
      }
      const now = Date.now();
      const target = new Date(start);
      target.setUTCHours(23, 59, 0, 0);
      const hoursRemaining = (target.getTime() - now) / 3600000;
      let leadHours;
      if (hoursRemaining <= 24) leadHours = 12;
      else if (hoursRemaining <= 72) leadHours = 24;
      else if (hoursRemaining <= 168) leadHours = 48;
      else if (hoursRemaining <= 336) leadHours = 72;
      else if (hoursRemaining <= 720) leadHours = 120;
      else leadHours = 168;
      const deadline = new Date(target.getTime() - leadHours * 3600000);
      return deadline;
    }

    function nextRoundSpec() {
      if (!state.calendar || !state.round || state.calendar.recurrence === "once" || state.calendar.recurrence === "custom") return null;
      const start = parseDate(state.round.periodStartDate || state.round.startDate);
      if (state.calendar.recurrence === "monthly") {
        const cycleDay = Math.max(1, Math.min(31, Number(state.calendar.monthlyCycleDay || 1)));
        start.setUTCMonth(start.getUTCMonth() + 1, 1);
        const year = start.getUTCFullYear();
        const month = start.getUTCMonth();
        const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
        start.setUTCDate(Math.min(cycleDay, lastDay));
      }
      else if (state.calendar.recurrence === "weekly") start.setUTCDate(start.getUTCDate() + 7);
      else start.setUTCDate(start.getUTCDate() + Math.max(1, Number(state.calendar.periodDays || 30)));
      return periodSpec(state.calendar, dateKey(start));
    }

    function neighborMonthIds() {
      const month = utcMonthStart();
      return new Set([
        monthId(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() - 1, 1))),
        monthId(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1)))
      ]);
    }

    function dateKey(date) {
      return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
    }

    function parseDate(value) {
      const [year, month, day] = value.split("-").map(Number);
      return new Date(Date.UTC(year, month - 1, day));
    }

    function dateVotingExpirationMap(startDate, endDate) {
      const expirations = {};
      for (let date = parseDate(startDate); date <= parseDate(endDate); date.setUTCDate(date.getUTCDate() + 1)) {
        const expiresAt = new Date(date.getTime());
        expiresAt.setUTCDate(expiresAt.getUTCDate() + 1);
        expirations[dateKey(date)] = expiresAt;
      }
      return expirations;
    }

    function roundDateKeys(round) {
      const dates = [];
      for (let date = parseDate(round.startDate); date <= parseDate(round.endDate); date.setUTCDate(date.getUTCDate() + 1)) {
        dates.push(dateKey(date));
      }
      return dates;
    }

    function isVoteDateAllowed(date, round = state.round) {
      return isDateAllowedForVoting(date, round);
    }

    function voteDateLockMessage(date, round = state.round) {
      if (isVoteDateAllowed(date, round)) return "";
      if (!round?.dateVotingExpiresAt?.[date]) {
        return "Este periodo aún no tiene activada la protección de fechas. Pide a un moderador que abra Gestionar para actualizarlo.";
      }
      return "Este día ya pasó. Un moderador debe desbloquearlo para permitir nuevas votaciones.";
    }

    async function ensureRoundDatePolicy(round) {
      if (!round || !canManage() || !state.selectedCalendarId) return false;
      const calendarId = state.selectedCalendarId;
      const key = `${calendarId}:${round.roundId}`;
      if (state.datePolicyMigrationPromises.has(key)) return state.datePolicyMigrationPromises.get(key);
      const currentExpirations = round.dateVotingExpiresAt
        && typeof round.dateVotingExpiresAt === "object"
        ? { ...round.dateVotingExpiresAt }
        : {};
      let changed = !Array.isArray(round.unlockedPastDates);
      roundDateKeys(round).forEach(date => {
        if (!Object.prototype.hasOwnProperty.call(currentExpirations, date)) {
          Object.assign(currentExpirations, dateVotingExpirationMap(date, date));
          changed = true;
        }
      });
      if (!changed) return true;
      const migration = (async () => {
        try {
          const unlockedPastDates = Array.isArray(round.unlockedPastDates) ? round.unlockedPastDates : [];
          await updateDoc(doc(db, "calendars", calendarId, "rounds", round.roundId), {
            dateVotingExpiresAt: currentExpirations,
            unlockedPastDates
          });
          if (state.selectedCalendarId === calendarId) {
            const updatedRound = { ...round, dateVotingExpiresAt: currentExpirations, unlockedPastDates };
            state.rounds = state.rounds.map(item => item.roundId === round.roundId ? updatedRound : item);
            if (state.round?.roundId === round.roundId) state.round = updatedRound;
            scheduleCalendarDraw();
            if ($("#manage-dialog").open) renderPastDateUnlocks();
          }
          return true;
        } catch (error) {
          console.error(`No se pudo activar el bloqueo de fechas pasadas en el periodo ${round.roundId}.`, error);
          if (state.selectedCalendarId === calendarId) {
            showError(friendlyErrorMessage(error, "No se pudo actualizar la protección de fechas pasadas. Un moderador debe volver a intentarlo desde Gestionar."));
          }
          return false;
        }
      })();
      state.datePolicyMigrationPromises.set(key, migration);
      try {
        return await migration;
      } finally {
        if (state.datePolicyMigrationPromises.get(key) === migration) {
          state.datePolicyMigrationPromises.delete(key);
        }
      }
    }

    function escapeHtml(value) {
      return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
      })[character]);
    }

    function showError(message) {
      clearGlobalNotice();
      $("#global-error").textContent = message;
      $("#global-error").classList.remove("hidden");
    }

    function clearError() {
      $("#global-error").textContent = "";
      $("#global-error").classList.add("hidden");
    }

    function clearGlobalNotice() {
      if (globalNoticeTimeout) window.clearTimeout(globalNoticeTimeout);
      globalNoticeTimeout = null;
      const notice = $("#global-notice");
      notice.textContent = "";
      notice.classList.add("hidden");
      notice.classList.remove("success");
    }

    function showNotice(message, success = false) {
      clearError();
      clearGlobalNotice();
      const notice = $("#global-notice");
      notice.textContent = message;
      notice.classList.toggle("success", success);
      notice.classList.remove("hidden");
      if (success) {
        globalNoticeTimeout = window.setTimeout(clearGlobalNotice, 6000);
      }
    }

    function setDashboardNotice(message = "") {
      const notice = $("#dashboard-notice");
      notice.textContent = message;
      notice.classList.toggle("hidden", !message);
    }

    function friendlyErrorMessage(error, fallback = "No se pudo completar la acción. Comprueba tu conexión y vuelve a intentarlo.") {
      const code = String(error?.code || "").toLowerCase();
      if (code === "permission-denied" || code === "firestore/permission-denied") {
        return `${fallback} Firestore rechazó este paso por falta de permisos.`;
      }
      const messages = {
        "auth/operation-not-allowed": "El acceso con correo y contraseña está desactivado. Pide a quien administra la aplicación que lo active.",
        "auth/invalid-email": "La dirección de correo no parece válida. Revísala e inténtalo de nuevo.",
        "auth/email-already-in-use": "Ya existe una cuenta con ese correo. Prueba a iniciar sesión.",
        "auth/email-already-exists": "Ya existe una cuenta con ese correo. Prueba a iniciar sesión.",
        "auth/weak-password": "La contraseña es demasiado fácil de adivinar. Elige otra de al menos 8 caracteres.",
        "auth/user-disabled": "Esta cuenta está desactivada. Contacta con quien administra la aplicación.",
        "auth/user-not-found": "No encontramos una cuenta con esos datos. Revisa el correo o crea una cuenta.",
        "auth/wrong-password": "El correo o la contraseña no son correctos. Revísalos e inténtalo otra vez.",
        "auth/invalid-credential": "El correo o la contraseña no son correctos. Revísalos e inténtalo otra vez.",
        "auth/invalid-login-credentials": "El correo o la contraseña no son correctos. Revísalos e inténtalo otra vez.",
        "auth/missing-password": "Escribe tu contraseña para continuar.",
        "auth/invalid-password": "La contraseña no es correcta. Revísala e inténtalo otra vez.",
        "auth/too-many-requests": "Ha habido demasiados intentos. Espera un poco y vuelve a intentarlo.",
        "auth/network-request-failed": "No hay conexión con el servicio. Comprueba Internet e inténtalo de nuevo.",
        "auth/popup-closed-by-user": "Se cerró la ventana de inicio de sesión antes de terminar. Puedes volver a intentarlo.",
        "auth/popup-blocked": "El navegador bloqueó la ventana de inicio de sesión. Permite las ventanas emergentes e inténtalo de nuevo.",
        "auth/cancelled-popup-request": "Se canceló el inicio de sesión. Vuelve a intentarlo.",
        "auth/requires-recent-login": "Por seguridad, cierra sesión y vuelve a entrar antes de cambiar esta opción.",
        "auth/provider-already-linked": "Esta opción ya está vinculada a tu cuenta.",
        "auth/credential-already-in-use": "Ese correo ya está asociado a otra cuenta.",
        "auth/account-exists-with-different-credential": "Ya existe una cuenta con ese correo. Prueba a entrar con el método que usaste al crearla.",
        "auth/invalid-verification-code": "El código no es válido. Revísalo o solicita uno nuevo.",
        "auth/expired-action-code": "Este enlace ya caducó. Solicita uno nuevo e inténtalo otra vez.",
        "email-required": "Escribe primero tu correo electrónico.",
        "unauthenticated": "Tu sesión ha caducado. Cierra sesión, vuelve a entrar e inténtalo de nuevo.",
        "firestore/unauthenticated": "Tu sesión ha caducado. Cierra sesión, vuelve a entrar e inténtalo de nuevo.",
        "unavailable": "El servicio no responde por el momento. Comprueba tu conexión y vuelve a intentarlo en unos minutos.",
        "firestore/unavailable": "El servicio no responde por el momento. Comprueba tu conexión y vuelve a intentarlo en unos minutos.",
        "deadline-exceeded": "La operación tardó demasiado. Comprueba tu conexión y vuelve a intentarlo.",
        "firestore/deadline-exceeded": "La operación tardó demasiado. Comprueba tu conexión y vuelve a intentarlo.",
        "resource-exhausted": "Se alcanzó un límite temporal del servicio. Espera un poco y vuelve a intentarlo.",
        "firestore/resource-exhausted": "Se alcanzó un límite temporal del servicio. Espera un poco y vuelve a intentarlo.",
        "not-found": "No encontramos ese elemento. Puede que se haya eliminado; actualiza la página e inténtalo de nuevo.",
        "firestore/not-found": "No encontramos ese elemento. Puede que se haya eliminado; actualiza la página e inténtalo de nuevo.",
        "already-exists": "Ese elemento ya existe. Actualiza la página para ver los cambios.",
        "firestore/already-exists": "Ese elemento ya existe. Actualiza la página para ver los cambios.",
        "failed-precondition": "Falta completar una configuración necesaria. Actualiza la página y, si el problema continúa, avisa a quien administra la aplicación.",
        "firestore/failed-precondition": "Falta completar una configuración necesaria. Actualiza la página y, si el problema continúa, avisa a quien administra la aplicación.",
        "timeout": "La operación tardó demasiado. Comprueba tu conexión y vuelve a intentarlo."
      };
      if (messages[code]) return messages[code];
      if (!code && typeof error?.message === "string" &&
          /^(El nombre|La contraseña|Escribe primero|No hay una sesión|El periodo ya no existe|No se encontró la membresía)/i.test(error.message)) {
        return error.message;
      }
      return fallback;
    }

    function showAuthError(error, fallback = "No se pudo iniciar sesión. Comprueba tus datos y vuelve a intentarlo.") {
      const output = $("#auth-error");
      output.textContent = friendlyErrorMessage(error, fallback);
      output.classList.remove("hidden");
    }

    function clearAuthError() {
      const output = $("#auth-error");
      output.textContent = "";
      output.classList.add("hidden");
      $("#auth-success").textContent = "";
      $("#auth-success").classList.add("hidden");
    }

    function setSync(message, status = "ok") {
      $("#sync-label").textContent = message;
      $("#sync-status").dataset.state = status;
    }

    function canManage() {
      return state.role === "owner" || state.role === "moderator";
    }

    function roleLabel(role) {
      return ({
        owner: "Propietario",
        moderator: "Moderador",
        member: "Participante"
      })[role] || "Participante";
    }

    function currentMembership() {
      return state.members.find(member => member.uid === state.user?.uid);
    }

    function playerName(uid) {
      return state.members.find(member => member.uid === uid)?.name || "";
    }

    function scheduleCalendarDraw() {
      if (calendarDrawScheduled) return;
      calendarDrawScheduled = true;
      requestAnimationFrame(() => {
        calendarDrawScheduled = false;
        drawCalendar();
      });
    }

    function subscribeCalendarAttachments(calendarId) {
      state.attachmentUnsubscribe?.();
      state.attachments = [];
      renderCalendarAttachments();
      state.attachmentUnsubscribe = onSnapshot(
        query(
          collection(db, "calendars", calendarId, "attachments"),
          orderBy("createdAt", "desc"),
          limit(250)
        ),
        snapshot => {
          state.attachments = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
          renderCalendarAttachments();
        },
        error => {
          console.error(`No se pudieron cargar los documentos del calendario ${calendarId}.`, error);
          $("#calendar-attachment-error").textContent = friendlyErrorMessage(error, "No se pudieron cargar los documentos compartidos. Actualiza la página y vuelve a intentarlo.");
        }
      );
    }

    function showActionDialog({ title, message, confirmLabel = "Confirmar", danger = false, inputValue }) {
      if (actionDialogResolve) throw new Error("Ya hay un diálogo de acción abierto.");
      const dialog = $("#action-dialog");
      const inputField = $("#action-input-field");
      const hasInput = typeof inputValue === "string";
      $("#action-dialog-title").textContent = title;
      $("#action-dialog-message").textContent = message;
      $("#action-confirm").textContent = confirmLabel;
      $("#action-confirm").classList.toggle("danger", danger);
      $("#action-confirm").classList.toggle("primary", !danger);
      inputField.classList.toggle("hidden", !hasInput);
      $("#action-input").value = hasInput ? inputValue : "";
      return new Promise(resolve => {
        actionDialogResolve = resolve;
        dialog.showModal();
        if (hasInput) $("#action-input").focus();
      });
    }

    function finishActionDialog(result) {
      if (!actionDialogResolve) return;
      const resolve = actionDialogResolve;
      actionDialogResolve = null;
      resolve(result);
      if ($("#action-dialog").open) $("#action-dialog").close();
    }

    function unsubscribeCalendar() {
      state.unsubscribe.forEach(unsubscribe => unsubscribe());
      state.unsubscribe = [];
      state.monthUnsubscribe.forEach(unsubscribe => unsubscribe());
      state.monthUnsubscribe = [];
      state.calendarChatUnsubscribe?.();
      state.calendarChatUnsubscribe = null;
      state.featuredChatUnsubscribe?.();
      state.featuredChatUnsubscribe = null;
      state.directChatUnsubscribe?.();
      state.directChatUnsubscribe = null;
      state.attachmentUnsubscribe?.();
      state.attachmentUnsubscribe = null;
      state.chatMessages = [];
      state.featuredChatMessages = [];
      state.directMessages = [];
      state.attachments = [];
      state.dayNotes = [];
      renderCalendarChat();
    }

    async function signIn() {
      googleSignInButton.disabled = true;
      googleSignInButton.textContent = "Conectando con Google…";
      clearAuthError();
      try {
        await signInWithPopup(auth, provider);
      } catch (error) {
        console.error("No se pudo iniciar sesión con Google.", error);
        showAuthError(error, "No se pudo iniciar sesión con Google. Vuelve a intentarlo.");
      } finally {
        googleSignInButton.disabled = false;
        googleSignInButton.innerHTML = originalGoogleButtonMarkup;
      }
    }

    function renderAuthMode() {
      const creating = state.authMode === "signup";
      $("#auth-name-field").classList.toggle("hidden", !creating);
      $("#auth-name").required = creating;
      $("#auth-password").autocomplete = creating ? "new-password" : "current-password";
      $("#email-auth-submit").textContent = creating ? "Crear cuenta" : "Entrar con correo";
      $("#toggle-auth-mode").textContent = creating ? "Ya tengo cuenta" : "Crear cuenta";
      clearAuthError();
    }

    async function signInWithEmail(event) {
      event.preventDefault();
      const email = $("#auth-email").value.trim().toLowerCase();
      const password = $("#auth-password").value;
      const name = $("#auth-name").value.trim();
      const button = $("#email-auth-submit");
      button.disabled = true;
      clearAuthError();
      try {
        if (state.authMode === "signup") {
          if (name.length < 2) throw new Error("El nombre debe tener al menos 2 caracteres.");
          if (password.length < 8) throw new Error("La contraseña debe tener al menos 8 caracteres.");
          const credential = await createUserWithEmailAndPassword(auth, email, password);
          await updateProfile(credential.user, { displayName: name });
          await credential.user.getIdToken(true);
          updateUserTools(credential.user);
        } else {
          await signInWithEmailAndPassword(auth, email, password);
        }
      } catch (error) {
        console.error("No se pudo acceder con correo y contraseña.", error);
        showAuthError(error);
      } finally {
        button.disabled = false;
      }
    }

    async function resetPassword() {
      const email = $("#auth-email").value.trim().toLowerCase();
      if (!email) {
        showAuthError({ code: "email-required", message: "Escribe primero tu correo electrónico." });
        return;
      }
      const button = $("#reset-password-button");
      button.disabled = true;
      clearAuthError();
      try {
        await sendPasswordResetEmail(auth, email);
        $("#auth-success").textContent = "Si existe una cuenta con ese correo, recibirás un enlace para restablecer la contraseña.";
        $("#auth-success").classList.remove("hidden");
      } catch (error) {
        console.error("No se pudo enviar el restablecimiento de contraseña.", error);
        showAuthError(error, "No se pudo enviar el enlace. Comprueba el correo e inténtalo de nuevo.");
      } finally {
        button.disabled = false;
      }
    }

    function updateUserTools(user) {
      const displayName = user.displayName || user.email || "Usuario";
      $("#user-label").textContent = displayName;
      const avatar = $("#profile-button");
      if (user.photoURL) {
        avatar.innerHTML = `<img src="${escapeHtml(user.photoURL)}" alt="">`;
      } else {
        avatar.textContent = displayName.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
      }
    }

    function userDocument(user = state.user) {
      return doc(db, "users", user.uid);
    }

    function notificationPreferences(settings = state.userSettings) {
      const saved = settings.notificationPreferences || {};
      return {
        channels: { ...DEFAULT_NOTIFICATION_PREFERENCES.channels, ...(saved.channels || {}) },
        events: { ...DEFAULT_NOTIFICATION_PREFERENCES.events, ...(saved.events || {}) }
      };
    }

    async function subscribeUserProfile(user) {
      state.userSettingsUnsubscribe?.();
      state.userNotificationsUnsubscribe?.();
      state.userSettings = {};
      state.userNotifications = [];
      const profileRef = userDocument(user);
      const profileSnapshot = await getDoc(profileRef);
      if (!profileSnapshot.exists()) {
        await setDoc(profileRef, {
          email: user.email?.trim().toLowerCase() || "",
          name: String(user.displayName || user.email || "Usuario").slice(0, 80),
          notificationPreferences: DEFAULT_NOTIFICATION_PREFERENCES,
          googleCalendarEnabled: false,
          googleCalendarCalendarIds: [],
          updatedAt: serverTimestamp()
        });
      }
      const currentProfile = profileSnapshot.exists() ? profileSnapshot : await getDoc(profileRef);
      state.userSettings = currentProfile.exists() ? currentProfile.data() : {};
      state.userSettingsUnsubscribe = onSnapshot(profileRef, snapshot => {
        if (state.user?.uid !== user.uid) return;
        const previousCalendarIds = state.userSettings.googleCalendarCalendarIds || [];
        const wasGoogleCalendarEnabled = state.userSettings.googleCalendarEnabled === true;
        state.userSettings = snapshot.exists() ? snapshot.data() : {};
        renderNotificationSettings();
        renderFinalSelection();
        if (wasGoogleCalendarEnabled !== (state.userSettings.googleCalendarEnabled === true)
          || previousCalendarIds.join("|") !== (state.userSettings.googleCalendarCalendarIds || []).join("|")) {
          subscribeGoogleCalendarRounds();
          scheduleGoogleCalendarSync();
        }
      }, error => {
        console.error("No se pudieron cargar las preferencias de notificación.", error);
        showError(friendlyErrorMessage(error, "No se pudieron cargar tus preferencias. Recarga la página e inténtalo de nuevo."));
      });
      state.userNotificationsUnsubscribe = onSnapshot(query(
        collection(db, "users", user.uid, "notifications"),
        orderBy("createdAt", "desc"),
        limit(30)
      ), snapshot => {
        if (state.user?.uid !== user.uid) return;
        state.userNotifications = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
        const deletionNotifications = state.userNotifications.filter(item =>
          item.type === "calendarDeleted" && typeof item.calendarId === "string"
        );
        const deletedCalendarIds = new Set(deletionNotifications.map(item => item.calendarId));
        const removedCalendars = state.calendars.filter(calendar => deletedCalendarIds.has(calendar.id));
        if (removedCalendars.length) {
          state.calendars = state.calendars.filter(calendar => !deletedCalendarIds.has(calendar.id));
          writeCachedCalendarIds(user.uid, state.calendars.map(calendar => calendar.id));
          if (deletedCalendarIds.has(state.selectedCalendarId)) backToCalendars();
          renderDashboard();
          const notice = deletionNotifications.find(item =>
            removedCalendars.some(calendar => calendar.id === item.calendarId)
          );
          if (notice) setDashboardNotice(notice.body);
        }
        renderUserNotifications();
      }, error => {
        console.error("No se pudieron cargar las notificaciones de la cuenta.", error);
        showError(friendlyErrorMessage(error, "No se pudieron cargar tus notificaciones. Comprueba los permisos de la cuenta."));
      });
    }

    function renderNotificationSettings() {
      const form = $("#notification-settings-form");
      if (!form) return;
      const preferences = notificationPreferences();
      if (!notificationSettingsDirty) {
        $("#notify-email").checked = preferences.channels.email;
        $("#notify-in-app").checked = preferences.channels.inApp;
        $("#notify-push").checked = preferences.channels.push;
        $("#notify-results").checked = preferences.events.roundResults;
        $("#notify-round-start").checked = preferences.events.roundStarted;
        $("#notify-date-changes").checked = preferences.events.dateChanges;
        $("#notify-access-requests").checked = preferences.events.accessRequests;
        $("#notify-request-decisions").checked = preferences.events.requestDecisions;
        $("#notify-reopen-requests").checked = preferences.events.reopenRequests;
        $("#google-calendar-enabled").checked = state.userSettings.googleCalendarEnabled === true;
      }
      const configured = Boolean(googleCalendarOAuthClientId);
      $("#google-calendar-connect").textContent = state.googleCalendarAccessToken
        && Date.now() < state.googleCalendarAccessTokenExpiresAt
        ? "Google Calendar autorizado en esta sesión"
        : "Autorizar Google Calendar";
      $("#google-calendar-profile-status").textContent = state.googleCalendarError
        || (!configured
          ? "Falta configurar el identificador público del cliente OAuth de Google."
          : state.userSettings.googleCalendarEnabled
            ? "La sincronización se actualiza al abrir esta web; no se guarda un token de Google en el servidor."
            : "Autoriza Google Calendar al añadir una fecha final; los cambios se sincronizan cuando vuelvas a abrir la web.");
    }

    function renderUserNotifications() {
      const container = $("#user-notifications");
      if (!container) return;
      const unreadCount = state.userNotifications.filter(item => !item.readAt).length;
      $("#user-notifications-section").classList.toggle("hidden", !state.userNotifications.length);
      $("#notifications-unread-count").textContent = unreadCount ? `(${unreadCount})` : "";
      container.innerHTML = state.userNotifications.length
        ? state.userNotifications.map(item => {
            const createdAt = item.createdAt?.toDate?.();
            const when = createdAt
              ? new Intl.DateTimeFormat("es-ES", { dateStyle: "short", timeStyle: "short" }).format(createdAt)
              : "Ahora";
            const calendarLink = item.type !== "calendarDeleted" && typeof item.calendarId === "string" && item.calendarId
              ? `${location.pathname}?calendar=${encodeURIComponent(item.calendarId)}`
              : "";
            return `<article class="notification-item${item.readAt ? "" : " unread"}">
              <div><strong>${escapeHtml(item.title || "Aviso")}</strong><p>${escapeHtml(item.body || "")}</p><small>${escapeHtml(when)}</small></div>
              <div class="inline">${calendarLink ? `<a class="button subtle" href="${escapeHtml(calendarLink)}">Abrir</a>` : ""}${item.readAt ? "" : `<button class="button subtle mark-notification-read" type="button" data-id="${escapeHtml(item.id)}">Marcar leído</button>`}</div>
            </article>`;
          }).join("")
        : '<p class="empty">No tienes notificaciones recientes.</p>';
      $("#user-notifications-section h3").textContent = unreadCount
        ? `Notificaciones recientes (${unreadCount} sin leer)`
        : "Notificaciones recientes";
    }

    async function markNotificationRead(notificationId) {
      try {
        await updateDoc(doc(db, "users", state.user.uid, "notifications", notificationId), {
          readAt: serverTimestamp()
        });
      } catch (error) {
        console.error("No se pudo marcar la notificación como leída.", error);
        showError(friendlyErrorMessage(error, "No se pudo actualizar la notificación. Vuelve a intentarlo."));
      }
    }

    async function sha256Hex(value) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
      return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
    }

    async function registerPushToken() {
      if (!firebaseVapidKey) {
        throw new Error("Falta configurar la clave pública VAPID de Firebase Messaging.");
      }
      if (!("Notification" in window) || !("serviceWorker" in navigator) || !(await isSupported())) {
        throw new Error("Este navegador no es compatible con las notificaciones push.");
      }
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        throw new Error("No se concedió permiso para mostrar notificaciones en este navegador.");
      }
      const registration = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
      const token = await getToken(getMessaging(), {
        vapidKey: firebaseVapidKey,
        serviceWorkerRegistration: registration
      });
      if (!token) throw new Error("Firebase Messaging no devolvió un token para este navegador.");
      const tokenId = await sha256Hex(token);
      await setDoc(doc(db, "users", state.user.uid, "pushTokens", tokenId), {
        token, updatedAt: serverTimestamp()
      }, { merge: true });
      if (!state.pushMessageUnsubscribe) {
        state.pushMessageUnsubscribe = onMessage(getMessaging(), payload => {
          if (Notification.permission !== "granted") return;
          const notification = payload.notification || payload.data || {};
          const displayed = new Notification(notification.title || "Calendario actualizado", {
            body: notification.body || "Hay novedades en uno de tus calendarios."
          });
          displayed.onclick = () => {
            window.focus();
            if (payload.data?.url) location.href = payload.data.url;
          };
        });
      }
    }

    async function removePushTokens() {
      const tokens = await getDocs(collection(db, "users", state.user.uid, "pushTokens"));
      for (let offset = 0; offset < tokens.docs.length; offset += 450) {
        const batch = writeBatch(db);
        tokens.docs.slice(offset, offset + 450).forEach(item => batch.delete(item.ref));
        await batch.commit();
      }
      if ("serviceWorker" in navigator && await isSupported()) {
        await deleteToken(getMessaging());
      }
    }

    async function saveNotificationSettings(event) {
      event.preventDefault();
      const userUid = state.user?.uid;
      const generation = state.googleCalendarSessionGeneration;
      if (!userUid) return;
      const errorElement = $("#notification-settings-error");
      const button = $("#notification-settings-form button[type=submit]");
      errorElement.textContent = "";
      button.disabled = true;
      const googleCalendarEnabled = $("#google-calendar-enabled").checked;
      const wasGoogleCalendarEnabled = state.userSettings.googleCalendarEnabled === true;
      const preferences = {
        channels: {
          email: $("#notify-email").checked,
          inApp: $("#notify-in-app").checked,
          push: $("#notify-push").checked
        },
        events: {
          roundStarted: $("#notify-round-start").checked,
          roundResults: $("#notify-results").checked,
          dateChanges: $("#notify-date-changes").checked,
          accessRequests: $("#notify-access-requests").checked,
          requestDecisions: $("#notify-request-decisions").checked,
          reopenRequests: $("#notify-reopen-requests").checked
        }
      };
      try {
        if (preferences.channels.push) await registerPushToken();
        else await removePushTokens();
        let googleAccessToken = "";
        if (googleCalendarEnabled && !wasGoogleCalendarEnabled) {
          googleAccessToken = await requestGoogleAccessToken("consent");
        } else if (!googleCalendarEnabled && wasGoogleCalendarEnabled) {
          const confirmed = await showActionDialog({
            title: "Desactivar Google Calendar",
            message: "¿Desactivar la sincronización y quitar de tu Google Calendar los eventos que añadió esta aplicación?",
            confirmLabel: "Desactivar y quitar",
            danger: true
          });
          if (!confirmed) {
            $("#google-calendar-enabled").checked = wasGoogleCalendarEnabled;
            return;
          }
          if ((state.userSettings.googleCalendarCalendarIds || []).length) {
            googleAccessToken = await requestGoogleAccessToken("consent");
            ensureGoogleCalendarSession(userUid, generation);
            await syncGoogleCalendar(googleAccessToken, {
              enabled: false,
              calendarIds: state.userSettings.googleCalendarCalendarIds || []
            });
          }
        }
        ensureGoogleCalendarSession(userUid, generation);
        await setDoc(userDocument(), {
          email: state.user.email?.trim().toLowerCase() || "",
          notificationPreferences: preferences,
          googleCalendarEnabled,
          updatedAt: serverTimestamp()
        }, { merge: true });
        ensureGoogleCalendarSession(userUid, generation);
        state.userSettings = { ...state.userSettings, googleCalendarEnabled };
        subscribeGoogleCalendarRounds();
        if (googleCalendarEnabled && googleAccessToken
          && (state.userSettings.googleCalendarCalendarIds || []).length) {
          await syncGoogleCalendar(googleAccessToken);
        }
        notificationSettingsDirty = false;
        $("#profile-dialog").close();
        showNotice("Preferencias de avisos y sincronización guardadas.", true);
      } catch (error) {
        if (state.user?.uid !== userUid || state.googleCalendarSessionGeneration !== generation) return;
        console.error("No se pudieron guardar las preferencias de notificación.", error);
        errorElement.textContent = friendlyErrorMessage(error, "No se pudieron guardar tus preferencias.");
      } finally {
        button.disabled = false;
      }
    }

    function loadGoogleIdentityServices() {
      if (window.google?.accounts?.oauth2) return Promise.resolve();
      if (googleIdentityPromise) return googleIdentityPromise;
      googleIdentityPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://accounts.google.com/gsi/client";
        script.async = true;
        script.onload = () => window.google?.accounts?.oauth2
          ? resolve()
          : reject(new Error("Google Identity Services no se pudo inicializar."));
        script.onerror = () => reject(new Error("No se pudo cargar Google Identity Services."));
        document.head.append(script);
      }).catch(error => {
        googleIdentityPromise = null;
        throw error;
      });
      return googleIdentityPromise;
    }

    if (googleCalendarOAuthClientId) {
      loadGoogleIdentityServices().catch(error => {
        console.error("No se pudo precargar Google Identity Services.", error);
      });
    }

    function ensureGoogleCalendarSession(userUid, generation) {
      if (state.user?.uid !== userUid || state.googleCalendarSessionGeneration !== generation) {
        throw new Error("La cuenta cambió durante la autorización. Vuelve a iniciar la sincronización.");
      }
    }

    async function requestGoogleAccessToken(prompt = "") {
      if (!state.user) throw new Error("Inicia sesión antes de autorizar Google Calendar.");
      const userUid = state.user.uid;
      const generation = state.googleCalendarSessionGeneration;
      if (!googleCalendarOAuthClientId) {
        throw new Error("Falta configurar el identificador público del cliente OAuth de Google.");
      }
      if (!prompt && state.googleCalendarAccessToken
        && Date.now() + 60000 < state.googleCalendarAccessTokenExpiresAt) {
        return state.googleCalendarAccessToken;
      }
      await loadGoogleIdentityServices();
      ensureGoogleCalendarSession(userUid, generation);
      return new Promise((resolve, reject) => {
        const tokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: googleCalendarOAuthClientId,
          scope: "https://www.googleapis.com/auth/calendar.events",
          callback: response => {
            if (response.error) {
              reject(new Error(`Google no autorizó Calendar: ${response.error}.`));
              return;
            }
            if (!response.access_token) {
              reject(new Error("Google no devolvió un token para Google Calendar."));
              return;
            }
            try {
              ensureGoogleCalendarSession(userUid, generation);
            } catch (error) {
              reject(error);
              return;
            }
            state.googleCalendarAccessToken = response.access_token;
            state.googleCalendarAccessTokenExpiresAt = Date.now() + Number(response.expires_in || 3600) * 1000;
            state.googleCalendarError = "";
            renderNotificationSettings();
            resolve(response.access_token);
          },
          error_callback: response => reject(new Error(
            response.type === "popup_closed"
              ? "Se cerró la autorización de Google antes de terminar."
              : "No se pudo abrir la ventana de autorización de Google."
          ))
        });
        tokenClient.requestAccessToken({ prompt });
      });
    }

    async function googleCalendarApiRequest(path, accessToken, method = "GET", body = null) {
      const response = await fetch(`https://www.googleapis.com/calendar/v3${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(body ? { "Content-Type": "application/json" } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      const responseText = await response.text();
      let result = null;
      if (responseText) {
        try {
          result = JSON.parse(responseText);
        } catch {
          throw new Error("Google Calendar devolvió una respuesta que no se pudo leer.");
        }
      }
      if (!response.ok) {
        const error = new Error(
          result?.error?.message || `Google Calendar respondió con HTTP ${response.status}.`
        );
        error.status = response.status;
        throw error;
      }
      return result;
    }

    async function syncGoogleCalendar(accessToken, options = {}) {
      if (!state.user) throw new Error("Inicia sesión antes de sincronizar Google Calendar.");
      const userUid = state.user.uid;
      const generation = state.googleCalendarSessionGeneration;
      const previousSync = state.googleCalendarSyncPromise || Promise.resolve();
      const currentSync = previousSync.catch(() => {})
        .then(() => {
          ensureGoogleCalendarSession(userUid, generation);
          return performGoogleCalendarSync(accessToken, options, userUid, generation);
        });
      state.googleCalendarSyncPromise = currentSync;
      try {
        return await currentSync;
      } finally {
        if (state.googleCalendarSyncPromise === currentSync) state.googleCalendarSyncPromise = null;
      }
    }

    async function performGoogleCalendarSync(accessToken, options, userUid, generation) {
      ensureGoogleCalendarSession(userUid, generation);
      if (state.googleCalendarSyncTimer) {
        window.clearTimeout(state.googleCalendarSyncTimer);
        state.googleCalendarSyncTimer = null;
      }
      const enabled = options.enabled ?? (state.userSettings.googleCalendarEnabled === true);
      const calendarIds = options.calendarIds
        ?? state.userSettings.googleCalendarCalendarIds
        ?? [];
      const subscribedIds = enabled ? new Set(calendarIds) : new Set();
      const existingSnapshot = await getDocs(collection(db, "users", userUid, "googleCalendarEvents"));
      ensureGoogleCalendarSession(userUid, generation);
      const existingById = new Map(existingSnapshot.docs.map(item => [item.id, { id: item.id, ...item.data() }]));
      const desired = new Map();
      const today = dateKey(new Date());
      const calendars = state.calendars.filter(calendar => subscribedIds.has(calendar.id));
      for (const calendar of calendars) {
        const rounds = await getDocs(collection(db, "calendars", calendar.id, "rounds"));
        ensureGoogleCalendarSession(userUid, generation);
        for (const roundDocument of rounds.docs) {
          const round = roundDocument.data();
          if (!round.selectionFinalizedAt || !Array.isArray(round.selectedDates)) continue;
          const roundId = round.roundId || roundDocument.id;
          const selectedDates = [...new Set(round.selectedDates)].filter(value =>
            typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
          ).sort();
          for (let index = 0; index < selectedDates.length; index += 1) {
            const date = selectedDates[index];
            const eventHash = await sha256Hex(`${userUid}:${calendar.id}:${roundId}:${index + 1}`);
            const eventId = [...eventHash]
              .map(character => String.fromCharCode(97 + Number.parseInt(character, 16)))
              .join("");
            if (date < today && !existingById.has(eventId)) continue;
            const nextDate = parseDate(date);
            nextDate.setUTCDate(nextDate.getUTCDate() + 1);
            desired.set(eventId, {
              eventId,
              calendarId: calendar.id,
              roundId,
              date,
              body: {
                id: eventId,
                summary: calendar.name || "Quedada",
                description: `${eventLabel(calendar)} · periodo ${roundId}\n${location.origin}${location.pathname}?calendar=${encodeURIComponent(calendar.id)}`,
                start: { date },
                end: { date: dateKey(nextDate) },
                reminders: { useDefault: true }
              }
            });
          }
        }
      }

      for (const [eventId, event] of desired) {
        ensureGoogleCalendarSession(userUid, generation);
        const eventPath = `/calendars/primary/events/${eventId}`;
        try {
          await googleCalendarApiRequest(eventPath, accessToken, "PUT", event.body);
        } catch (error) {
          if (error.status !== 404) throw error;
          await googleCalendarApiRequest("/calendars/primary/events", accessToken, "POST", event.body);
        }
        ensureGoogleCalendarSession(userUid, generation);
        await setDoc(doc(db, "users", userUid, "googleCalendarEvents", eventId), {
          eventId, calendarId: event.calendarId, roundId: event.roundId,
          date: event.date, updatedAt: serverTimestamp()
        });
      }
      for (const [eventId, event] of existingById) {
        if (desired.has(eventId)) continue;
        ensureGoogleCalendarSession(userUid, generation);
        try {
          await googleCalendarApiRequest(
            `/calendars/primary/events/${eventId}`, accessToken, "DELETE"
          );
        } catch (error) {
          if (error.status !== 404) throw error;
        }
        ensureGoogleCalendarSession(userUid, generation);
        await deleteDoc(doc(db, "users", userUid, "googleCalendarEvents", eventId));
      }
      ensureGoogleCalendarSession(userUid, generation);
      state.googleCalendarError = "";
      renderNotificationSettings();
      return desired.size;
    }

    function subscribeGoogleCalendarRounds() {
      const calendarIds = state.userSettings.googleCalendarEnabled === true
        ? [...new Set(state.userSettings.googleCalendarCalendarIds || [])].sort()
        : [];
      const availableIds = new Set(state.calendars.map(calendar => calendar.id));
      const subscribed = calendarIds.filter(calendarId => availableIds.has(calendarId));
      const key = `${state.user?.uid || ""}:${subscribed.join("|")}`;
      if (key === state.googleCalendarSubscriptionKey) return;
      state.googleCalendarRoundUnsubscribers.forEach(unsubscribe => unsubscribe());
      state.googleCalendarRoundUnsubscribers = [];
      state.googleCalendarSubscriptionKey = key;
      subscribed.forEach(calendarId => {
        state.googleCalendarRoundUnsubscribers.push(onSnapshot(
          collection(db, "calendars", calendarId, "rounds"),
          () => scheduleGoogleCalendarSync(),
          error => {
            console.error(`No se pudieron observar las fechas de Google Calendar para ${calendarId}.`, error);
            state.googleCalendarError = friendlyErrorMessage(error, "No se pudieron observar los cambios de fecha.");
            renderNotificationSettings();
          }
        ));
      });
    }

    function scheduleGoogleCalendarSync() {
      if (!state.googleCalendarAccessToken
        || Date.now() >= state.googleCalendarAccessTokenExpiresAt
        || state.userSettings.googleCalendarEnabled !== true) return;
      if (state.googleCalendarSyncTimer) window.clearTimeout(state.googleCalendarSyncTimer);
      const userUid = state.user?.uid;
      const generation = state.googleCalendarSessionGeneration;
      state.googleCalendarSyncTimer = window.setTimeout(() => {
        syncGoogleCalendar(state.googleCalendarAccessToken).catch(error => {
          if (state.user?.uid !== userUid || state.googleCalendarSessionGeneration !== generation) return;
          console.error("No se pudo sincronizar Google Calendar.", error);
          state.googleCalendarError = friendlyErrorMessage(error, "No se pudieron actualizar los eventos de Google Calendar.");
          renderNotificationSettings();
        });
      }, 500);
    }

    async function syncGoogleCalendarOnOpen() {
      if (state.userSettings.googleCalendarEnabled !== true
        || !(state.userSettings.googleCalendarCalendarIds || []).length) return;
      const userUid = state.user?.uid;
      const generation = state.googleCalendarSessionGeneration;
      if (!userUid) return;
      try {
        const accessToken = await requestGoogleAccessToken("");
        ensureGoogleCalendarSession(userUid, generation);
        await syncGoogleCalendar(accessToken);
      } catch (error) {
        if (state.user?.uid !== userUid || state.googleCalendarSessionGeneration !== generation) return;
        state.googleCalendarError = friendlyErrorMessage(
          error, "Para sincronizar los eventos pendientes, vuelve a autorizar Google Calendar desde tu perfil."
        );
        renderNotificationSettings();
      }
    }

    async function startGoogleCalendarAuthorization() {
      const userUid = state.user?.uid;
      const generation = state.googleCalendarSessionGeneration;
      if (!userUid) return;
      try {
        const accessToken = await requestGoogleAccessToken("consent");
        ensureGoogleCalendarSession(userUid, generation);
        const calendarIds = state.userSettings.googleCalendarCalendarIds || [];
        await setDoc(userDocument(), {
          googleCalendarEnabled: true,
          updatedAt: serverTimestamp()
        }, { merge: true });
        ensureGoogleCalendarSession(userUid, generation);
        state.userSettings = { ...state.userSettings, googleCalendarEnabled: true };
        subscribeGoogleCalendarRounds();
        await syncGoogleCalendar(accessToken, { enabled: true, calendarIds });
        showNotice("Google Calendar autorizado para esta sesión. Las fechas seleccionadas se han sincronizado.", true);
      } catch (error) {
        if (state.user?.uid !== userUid || state.googleCalendarSessionGeneration !== generation) return;
        console.error("No se pudo autorizar Google Calendar.", error);
        state.googleCalendarError = friendlyErrorMessage(error, "No se pudo autorizar Google Calendar.");
        renderNotificationSettings();
        showError(state.googleCalendarError);
      }
    }

    async function toggleFinalCalendarSync() {
      if (!state.user || !state.calendar || !state.round?.selectedDates?.length) return;
      const userUid = state.user.uid;
      const generation = state.googleCalendarSessionGeneration;
      const currentIds = state.userSettings.googleCalendarCalendarIds || [];
      const subscribed = currentIds.includes(state.selectedCalendarId);
      if (state.googleCalendarError) {
        await startGoogleCalendarAuthorization();
        return;
      }
      if (subscribed && state.userSettings.googleCalendarEnabled === true) {
        const confirmed = await showActionDialog({
          title: "Dejar de sincronizar",
          message: `¿Quitar de tu Google Calendar las fechas de «${state.calendar.name}»?`,
          confirmLabel: "Quitar eventos",
          danger: true
        });
        if (!confirmed) return;
      }
      try {
        const accessToken = await requestGoogleAccessToken("consent");
        ensureGoogleCalendarSession(userUid, generation);
        const nextIds = subscribed && state.userSettings.googleCalendarEnabled === true
          ? currentIds.filter(calendarId => calendarId !== state.selectedCalendarId)
          : [...new Set([...currentIds, state.selectedCalendarId])];
        const enabled = true;
        await setDoc(userDocument(), {
          googleCalendarEnabled: enabled,
          googleCalendarCalendarIds: nextIds,
          updatedAt: serverTimestamp()
        }, { merge: true });
        ensureGoogleCalendarSession(userUid, generation);
        state.userSettings = {
          ...state.userSettings, googleCalendarEnabled: enabled, googleCalendarCalendarIds: nextIds
        };
        subscribeGoogleCalendarRounds();
        await syncGoogleCalendar(accessToken, { enabled, calendarIds: nextIds });
        showNotice(
          nextIds.includes(state.selectedCalendarId)
            ? "Las fechas seleccionadas se han añadido a Google Calendar y se actualizarán cuando abras la web."
            : "Se han quitado de Google Calendar las fechas sincronizadas de este calendario.",
          true
        );
      } catch (error) {
        if (state.user?.uid !== userUid || state.googleCalendarSessionGeneration !== generation) return;
        console.error("No se pudo actualizar la sincronización de Google Calendar.", error);
        state.googleCalendarError = friendlyErrorMessage(error, "No se pudo actualizar Google Calendar.");
        renderNotificationSettings();
        showError(state.googleCalendarError);
      }
    }

    $("#google-calendar-controls").addEventListener("click", event => {
      const button = event.target.closest("[data-google-calendar-action]");
      if (button) toggleFinalCalendarSync();
    });

    async function saveProfile(event) {
      event.preventDefault();
      const user = auth.currentUser;
      const name = $("#profile-name").value.trim();
      $("#profile-error").textContent = "";
      $("#profile-success").textContent = "";
      if (!user) return;
      if (name.length < 2 || name.length > 40) {
        $("#profile-error").textContent = "El nombre debe tener entre 2 y 40 caracteres.";
        return;
      }
      const button = $("#profile-form button[type=submit]");
      button.disabled = true;
      try {
        await updateProfile(user, { displayName: name });
        await user.getIdToken(true);
        state.user = auth.currentUser;
        updateUserTools(state.user);
        await setDoc(userDocument(user), {
          email: user.email?.trim().toLowerCase() || "",
          name,
          updatedAt: serverTimestamp()
        }, { merge: true });
        const memberCalendarIds = new Set(
          state.calendars
            .filter(calendar => calendar.id)
            .map(calendar => calendar.id)
        );
        if (state.selectedCalendarId) memberCalendarIds.add(state.selectedCalendarId);

        let memberDocs = [];
        for (const calendarId of memberCalendarIds) {
          const memberRef = doc(db, "calendars", calendarId, "members", user.uid);
          const memberSnapshot = await getDoc(memberRef);
          if (memberSnapshot.exists()) memberDocs.push(memberSnapshot.ref);
        }

        try {
          const memberSnapshot = await getDocs(query(collectionGroup(db, "members"), where("uid", "==", user.uid)));
          memberSnapshot.docs.forEach(memberDoc => memberDocs.push(memberDoc.ref));
        } catch (error) {
          if (error?.code !== "failed-precondition") throw error;
          console.warn("El índice collectionGroup(members.uid) aún no está disponible; se actualizarán solo los calendarios conocidos.", error);
        }

        const uniqueMemberRefs = [...new Map(memberDocs.map(memberRef => [memberRef.path, memberRef])).values()];
        const ownerCalendarRefs = new Map(
          state.calendars
            .filter(calendar => calendar.ownerUid === user.uid)
            .map(calendar => [calendar.id, doc(db, "calendars", calendar.id)])
        );
        if (state.calendar?.ownerUid === user.uid) {
          ownerCalendarRefs.set(state.calendar.id, doc(db, "calendars", state.calendar.id));
        }
        const profileUpdates = [
          ...uniqueMemberRefs.map(ref => ({ ref, data: { name } })),
          ...[...ownerCalendarRefs.values()].map(ref => ({ ref, data: { ownerName: name } }))
        ];
        for (let offset = 0; offset < profileUpdates.length; offset += 450) {
          const batch = writeBatch(db);
          profileUpdates.slice(offset, offset + 450).forEach(update => batch.update(update.ref, update.data));
          await batch.commit();
        }
        state.calendars = state.calendars.map(calendar =>
          calendar.ownerUid === user.uid ? { ...calendar, ownerName: name } : calendar
        );
        if (state.calendar?.ownerUid === user.uid) state.calendar = { ...state.calendar, ownerName: name };
        if (state.selectedCalendarId) {
          state.members = state.members.map(member => member.uid === user.uid ? { ...member, name } : member);
          scheduleCalendarDraw();
        }
        renderDashboard();
        $("#profile-dialog").close();
        showNotice("Nombre actualizado.", true);
      } catch (error) {
        console.error("No se pudo guardar el nombre del perfil.", error);
        $("#profile-error").textContent = `${friendlyErrorMessage(error, "No se pudo guardar el nombre.")} El cambio de nombre podría haberse guardado en tu cuenta, pero no en todos los calendarios. Actualiza la página y, si continúa, pide ayuda a quien administra el calendario.`;
      } finally {
        button.disabled = false;
      }
    }

    async function deleteAccountCalendar(calendarId, calendarName) {
      const collections = [
        "availability", "participation", "votes", "selectionHistory", "roundRequests",
        "provisionalAvailability", "dayNotes", "rounds", "invitations", "accessRequests",
        "attachments", "chat", "directMessages", "members"
      ];
      const calendarRef = doc(db, "calendars", calendarId);
      for (const collectionName of collections) {
        await updateDoc(calendarRef, { deletionStartedAt: serverTimestamp() });
        const snapshot = await getDocs(collection(db, "calendars", calendarId, collectionName));
        if (collectionName === "members") {
          const recipients = snapshot.docs.filter(item => item.id !== state.user.uid);
          for (let offset = 0; offset < recipients.length; offset += 200) {
            const batch = writeBatch(db);
            recipients.slice(offset, offset + 200).forEach(item => {
              batch.set(doc(db, "users", item.id, "notifications", `calendar-deleted-${calendarId}`), {
                type: "calendarDeleted",
                title: "Calendario eliminado",
                body: `El calendario «${calendarName}» fue eliminado por un administrador.`,
                calendarId,
                createdAt: serverTimestamp()
              }, { merge: true });
            });
            await batch.commit();
          }
        }
        for (let offset = 0; offset < snapshot.docs.length; offset += 450) {
          const batch = writeBatch(db);
          snapshot.docs.slice(offset, offset + 450).forEach(item => batch.delete(item.ref));
          await batch.commit();
        }
      }
      await deleteDoc(calendarRef);
    }

    async function deleteAccountData(user) {
      const membershipSnapshot = await getDocs(query(
        collectionGroup(db, "members"),
        where("uid", "==", user.uid)
      ));
      const calendarRefs = new Map(
        membershipSnapshot.docs
          .map(memberDoc => memberDoc.ref.parent.parent)
          .filter(Boolean)
          .map(calendarRef => [calendarRef.id, calendarRef])
      );
      const ownedCalendarIds = new Set();
      const ownedSnapshot = await getDocs(query(
        collection(db, "calendars"),
        where("ownerUid", "==", user.uid)
      ));
      ownedSnapshot.docs.forEach(calendarDoc => {
        ownedCalendarIds.add(calendarDoc.id);
        calendarRefs.set(calendarDoc.id, calendarDoc.ref);
      });
      const accessRequests = await getDocs(query(
        collectionGroup(db, "accessRequests"),
        where("uid", "==", user.uid)
      ));
      for (let offset = 0; offset < accessRequests.docs.length; offset += 450) {
        const batch = writeBatch(db);
        accessRequests.docs.slice(offset, offset + 450).forEach(item => batch.delete(item.ref));
        await batch.commit();
      }

      const invitationQueries = await Promise.all([
        getDocs(query(
        collectionGroup(db, "invitations"),
        where("invitedBy", "==", user.uid)
        )),
        getDocs(query(
          collectionGroup(db, "invitations"),
          where("email", "==", user.email.trim().toLowerCase())
        ))
      ]);
      for (const calendarId of ownedCalendarIds) {
        const calendarSnapshot = await getDoc(doc(db, "calendars", calendarId));
        if (calendarSnapshot.exists()) {
          await deleteAccountCalendar(calendarId, calendarSnapshot.data().name || "Calendario");
        }
      }
      const externalInvitations = [...new Map(
        invitationQueries.flatMap(snapshot => snapshot.docs)
          .filter(item => !ownedCalendarIds.has(item.ref.parent.parent?.id))
          .map(item => [item.ref.path, item])
      ).values()];
      for (let offset = 0; offset < externalInvitations.length; offset += 450) {
        const batch = writeBatch(db);
        externalInvitations.slice(offset, offset + 450).forEach(item => batch.delete(item.ref));
        await batch.commit();
      }

      const personalCollections = [
        "availability", "participation", "votes", "selectionHistory", "roundRequests",
        "provisionalAvailability", "dayNotes",
        "attachments", "chat", "directMessages"
      ];
      for (const [calendarId] of calendarRefs) {
        if (ownedCalendarIds.has(calendarId)) continue;
        const memberRef = doc(db, "calendars", calendarId, "members", user.uid);
        const memberSnapshot = await getDoc(memberRef);
        if (!memberSnapshot.exists()) continue;
        for (const collectionName of personalCollections) {
          const collectionRef = collection(db, "calendars", calendarId, collectionName);
          let personalDocs;
          if (collectionName === "provisionalAvailability") {
            const snapshot = await getDocs(query(collectionRef, where("playerId", "==", user.uid)));
            personalDocs = snapshot.docs;
          } else if (collectionName === "directMessages") {
            const snapshot = await getDocs(query(collectionRef, where("participants", "array-contains", user.uid)));
            personalDocs = snapshot.docs;
          } else {
            const snapshot = await getDocs(collectionRef);
            personalDocs = snapshot.docs;
          }
          const operations = [];
          for (const item of personalDocs) {
            const data = item.data();
            if (collectionName === "selectionHistory") {
              const yesVotes = Array.isArray(data.yesVotes) ? data.yesVotes : [];
              const noVotes = Array.isArray(data.noVotes) ? data.noVotes : [];
              if (data.moderatorUid === user.uid) {
                if (data.status === "pending" && data.roundId) {
                  const roundRef = doc(db, "calendars", calendarId, "rounds", data.roundId);
                  const roundSnapshot = await getDoc(roundRef);
                  if (roundSnapshot.exists() && roundSnapshot.data().pendingProposalId === item.id) {
                    operations.push({ ref: roundRef, data: { pendingProposalId: null } });
                  }
                }
                operations.push({ ref: item.ref, delete: true });
              } else if (yesVotes.includes(user.uid) || noVotes.includes(user.uid)) {
                operations.push({
                  ref: item.ref,
                  data: {
                    yesVotes: yesVotes.filter(uid => uid !== user.uid),
                    noVotes: noVotes.filter(uid => uid !== user.uid)
                  }
                });
              }
              continue;
            }
            const isOwnData = [
              data.playerId, data.uid, data.senderUid, data.recipientUid, data.authorUid,
              data.uploaderUid, data.moderatorUid, data.invitedBy
            ].includes(user.uid) || (Array.isArray(data.participants) && data.participants.includes(user.uid));
            if (isOwnData) operations.push({ ref: item.ref, delete: true });
          }
          for (let offset = 0; offset < operations.length; offset += 450) {
            const batch = writeBatch(db);
            operations.slice(offset, offset + 450).forEach(operation => {
              if (operation.delete) batch.delete(operation.ref);
              else batch.update(operation.ref, operation.data);
            });
            await batch.commit();
          }
        }
        const calendarRef = calendarRefs.get(calendarId);
        const leaveBatch = writeBatch(db);
        leaveBatch.delete(memberRef);
        leaveBatch.update(calendarRef, { memberCount: increment(-1) });
        await leaveBatch.commit();
      }

      for (const subcollection of ["notifications", "pushTokens", "googleCalendarEvents"]) {
        const snapshot = await getDocs(collection(db, "users", user.uid, subcollection));
        for (let offset = 0; offset < snapshot.docs.length; offset += 450) {
          const batch = writeBatch(db);
          snapshot.docs.slice(offset, offset + 450).forEach(item => batch.delete(item.ref));
          await batch.commit();
        }
      }
    }

    async function deleteOwnAccount() {
      const user = auth.currentUser;
      if (!user?.uid || !user.email) return;
      const confirmed = await showActionDialog({
        title: "Solicitar eliminación de cuenta",
        message: `La cuenta ${user.email} quedará desactivada en la aplicación. Tendrás 24 horas para reabrirla iniciando sesión y pulsando «Reactivar mi cuenta». Si no la reabres en ese plazo, se eliminará permanentemente junto con tus datos y los calendarios de los que seas propietario. Los eventos ya sincronizados en Google Calendar no se eliminarán.`,
        confirmLabel: "Confirmar eliminación",
        danger: true
      });
      if (!confirmed) return;
      const button = $("#delete-account-button");
      button.disabled = true;
      $("#delete-account-error").textContent = "";
      try {
        const providers = new Set(user.providerData.map(item => item.providerId));
        if (providers.has("password")) {
          const password = $("#delete-account-password").value;
          if (!password) throw new Error("Introduce tu contraseña actual para confirmar la eliminación.");
          await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
        } else if (providers.has("google.com")) {
          await reauthenticateWithPopup(user, new GoogleAuthProvider());
        } else {
          throw new Error("Vuelve a iniciar sesión antes de eliminar esta cuenta.");
        }

        await updateDoc(userDocument(user), { deletionRequestedAt: serverTimestamp() });
        $("#profile-dialog").close();
        await onSignedIn(user);
        try {
          await signOut(auth);
        } catch (signOutError) {
          console.error("La solicitud quedó guardada, pero no se pudo cerrar sesión.", signOutError);
          $("#account-reactivation-error").textContent =
            "La solicitud se guardó correctamente. Cierra sesión desde esta pantalla para salir de la cuenta.";
        }
      } catch (error) {
        console.error("No se pudo solicitar la eliminación de la cuenta.", error);
        const detail = error?.code === "auth/requires-recent-login"
          ? "Vuelve a iniciar sesión y repite la operación."
          : friendlyErrorMessage(error, "No se pudo solicitar la eliminación. Comprueba tu conexión e inténtalo de nuevo.");
        $("#delete-account-error").textContent = detail;
        button.disabled = false;
      }
    }

    async function changePassword(event) {
      event.preventDefault();
      const user = auth.currentUser;
      const oldPassword = $("#current-password").value;
      const password = $("#new-password").value;
      const confirmation = $("#confirm-password").value;
      $("#password-error").textContent = "";
      $("#password-success").textContent = "";
      if (!user?.email) {
        $("#password-error").textContent = "No se encontró el correo de esta cuenta.";
        return;
      }
      if (password.length < 8) {
        $("#password-error").textContent = "La nueva contraseña debe tener al menos 8 caracteres.";
        return;
      }
      if (password !== confirmation) {
        $("#password-error").textContent = "Las contraseñas nuevas no coinciden.";
        return;
      }
      const hasPassword = user.providerData.some(providerInfo => providerInfo.providerId === "password");
      if (hasPassword && !oldPassword) {
        $("#password-error").textContent = "Introduce tu contraseña actual para confirmar el cambio.";
        return;
      }
      const button = $("#password-form button[type=submit]");
      button.disabled = true;
      try {
        const newCredential = EmailAuthProvider.credential(user.email, password);
        if (hasPassword) {
          await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, oldPassword));
          await updatePassword(user, password);
        } else {
          await linkWithCredential(user, newCredential);
        }
        $("#password-form").reset();
        const message = hasPassword
          ? "Contraseña actualizada."
          : "Contraseña añadida a tu cuenta. Ya puedes entrar con Google o con correo y contraseña.";
        $("#profile-dialog").close();
        showNotice(message, true);
      } catch (error) {
        console.error("No se pudo actualizar la contraseña.", error);
        $("#password-error").textContent = friendlyErrorMessage(error, "No se pudo cambiar la contraseña. Comprueba los datos e inténtalo de nuevo.");
      } finally {
        button.disabled = false;
      }
    }

    function formatChatTime(timestamp) {
      const date = timestamp?.toDate?.();
      return date ? new Intl.DateTimeFormat("es-ES", { dateStyle: "short", timeStyle: "short" }).format(date) : "Ahora";
    }

    function renderChatMessage(message, isDirect = false, featuredSummary = false) {
      const ownMessage = message.senderUid === state.user?.uid;
      const highlighted = !isDirect && message.featured === true;
      const recipient = message.recipientUid
        ? ` <span>· para ${escapeHtml(message.recipientName || playerName(message.recipientUid) || "Participante")}</span>`
        : "";
      const featureAction = !isDirect && canManage()
        ? `<button class="button subtle toggle-featured-message" type="button" data-id="${escapeHtml(message.id)}" aria-pressed="${highlighted}">${highlighted ? "Quitar destacado" : "Destacar"}</button>`
        : "";
      const ownerActions = ownMessage && !featuredSummary
        ? `<button class="button subtle edit-chat-message" type="button" data-id="${escapeHtml(message.id)}">Editar</button><button class="button danger delete-chat-message" type="button" data-id="${escapeHtml(message.id)}">Eliminar</button>`
        : "";
      const edited = message.editedAt ? " · editado" : "";
      return `<li class="chat-message${highlighted ? " featured" : ""}"><header><span>${escapeHtml(message.senderName || "Usuario")}${recipient}</span><time>${escapeHtml(formatChatTime(message.createdAt))}${edited}</time></header><p>${escapeHtml(message.text)}</p>${highlighted && !featuredSummary ? '<span class="featured-label">Destacado</span>' : ""}${featureAction || ownerActions ? `<div class="chat-message-actions">${featureAction}${ownerActions}</div>` : ""}</li>`;
    }

    function renderCalendarChat() {
      const recipientSelect = $("#chat-recipient");
      const selectedRecipient = recipientSelect.value;
      const members = state.members.filter(member => member.uid !== state.user?.uid);
      recipientSelect.innerHTML = '<option value="">Todo el calendario</option>' + members
        .map(member => `<option value="${escapeHtml(member.uid)}">${escapeHtml(member.name || member.email || "Participante")}</option>`)
        .join("");
      if (members.some(member => member.uid === selectedRecipient)) recipientSelect.value = selectedRecipient;
      const recipientUid = recipientSelect.value;
      const featuredMessages = recipientUid ? [] : [...state.featuredChatMessages]
        .filter(message => message.featured === true)
        .sort((a, b) => (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0));
      $("#featured-chat").classList.toggle("hidden", featuredMessages.length === 0);
      $("#featured-chat-messages").innerHTML = featuredMessages
        .map(message => renderChatMessage(message, false, true))
        .join("");
      const visibleMessages = recipientUid
        ? state.directMessages.filter(message =>
          (message.senderUid === state.user?.uid && message.recipientUid === recipientUid) ||
          (message.senderUid === recipientUid && message.recipientUid === state.user?.uid)
        )
        : state.chatMessages;
      const featuredById = new Map(
        (recipientUid ? [] : state.featuredChatMessages).map(message => [message.id, message])
      );
      const messages = [...visibleMessages]
        .map(message => featuredById.get(message.id) || message)
        .sort((a, b) =>
          (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0)
        );
      $("#calendar-chat-messages").innerHTML = messages
        .map(message => renderChatMessage(message, Boolean(recipientUid)))
        .join("") || `<li class="empty">${recipientUid ? "Todavía no hay mensajes directos con esta persona." : "Todavía no hay mensajes en este calendario."}</li>`;
      const list = $("#calendar-chat-messages");
      list.scrollTop = list.scrollHeight;
    }

    function subscribeCalendarChat(calendarId) {
      state.calendarChatUnsubscribe?.();
      state.featuredChatUnsubscribe?.();
      state.directChatUnsubscribe?.();
      state.chatMessages = [];
      state.featuredChatMessages = [];
      state.directMessages = [];
      $("#calendar-chat-error").textContent = "";
      renderCalendarChat();
      state.calendarChatUnsubscribe = onSnapshot(
        query(collection(db, "calendars", calendarId, "chat"), orderBy("createdAt", "desc"), limit(500)),
        snapshot => {
          state.chatMessages = snapshot.docs.map(message => ({ id: message.id, ...message.data() }));
          $("#calendar-chat-error").textContent = "";
          renderCalendarChat();
        },
        error => {
          console.error(`No se pudo sincronizar el chat del calendario ${calendarId}.`, error);
          $("#calendar-chat-error").textContent = friendlyErrorMessage(error, "No se pudo cargar el chat. Comprueba tu conexión y vuelve a intentarlo.");
        }
      );
      state.featuredChatUnsubscribe = onSnapshot(
        query(collection(db, "calendars", calendarId, "chat"), where("featured", "==", true)),
        snapshot => {
          state.featuredChatMessages = snapshot.docs.map(message => ({ id: message.id, ...message.data() }));
          $("#calendar-chat-error").textContent = "";
          renderCalendarChat();
        },
        error => {
          console.error(`No se pudieron cargar los mensajes destacados del calendario ${calendarId}.`, error);
          $("#calendar-chat-error").textContent = friendlyErrorMessage(error, "No se pudieron cargar los mensajes destacados. Comprueba tu conexión y vuelve a intentarlo.");
        }
      );
      let sentDirectMessages = [];
      let receivedDirectMessages = [];
      const directSubscriptionErrors = new Map();
      const updateDirectMessages = () => {
        state.directMessages = [...new Map(
          [...sentDirectMessages, ...receivedDirectMessages].map(message => [message.id, message])
        ).values()]
          .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0))
          .slice(0, 500);
        renderCalendarChat();
      };
      const subscribeDirectMessages = (field, setMessages) => onSnapshot(
        query(
          collection(db, "calendars", calendarId, "directMessages"),
          where(field, "==", state.user.uid),
          orderBy("createdAt", "desc"),
          limit(500)
        ),
        snapshot => {
          setMessages(snapshot.docs.map(message => ({ id: message.id, ...message.data() })));
          directSubscriptionErrors.delete(field);
          $("#calendar-chat-error").textContent = directSubscriptionErrors.size
            ? friendlyErrorMessage(directSubscriptionErrors.values().next().value, "No se pudieron cargar todos los mensajes directos.")
            : "";
          updateDirectMessages();
        },
        error => {
          console.error(`No se pudieron sincronizar los mensajes directos (${field}) del calendario ${calendarId}.`, error);
          directSubscriptionErrors.set(field, error);
          $("#calendar-chat-error").textContent = friendlyErrorMessage(error, "No se pudieron cargar los mensajes. Comprueba tu conexión y vuelve a intentarlo.");
        }
      );
      const unsubscribeSent = subscribeDirectMessages("senderUid", messages => {
        sentDirectMessages = messages;
      });
      const unsubscribeReceived = subscribeDirectMessages("recipientUid", messages => {
        receivedDirectMessages = messages;
      });
      state.directChatUnsubscribe = () => {
        unsubscribeSent();
        unsubscribeReceived();
      };
    }

    function renderCalendarAttachments() {
      const container = $("#calendar-attachments");
      if (!container) return;
      container.innerHTML = state.attachments.length
        ? state.attachments.map(item => {
            const own = item.uploaderUid === state.user?.uid;
            const canDelete = own || canManage();
            const size = item.size ? `${Math.ceil(item.size / 1024)} KB` : "Tamaño desconocido";
            const date = item.createdAt?.toDate
              ? new Intl.DateTimeFormat("es-ES", { dateStyle: "medium", timeStyle: "short" }).format(item.createdAt.toDate())
              : "Fecha pendiente";
            return `<article class="attachment-item">
              <div><strong>${escapeHtml(item.name || "Documento")}</strong><small>${escapeHtml(item.uploaderName || "Miembro")} · ${escapeHtml(date)} · ${escapeHtml(size)}</small></div>
              <div class="attachment-actions">
                ${item.dataUrl ? `<a class="button" href="${escapeHtml(item.dataUrl)}" download="${escapeHtml(item.name || "documento")}" target="_blank" rel="noopener">Abrir / descargar</a>` : ""}
                ${canDelete ? `<button class="button danger delete-attachment" type="button" data-id="${escapeHtml(item.id)}">Eliminar</button>` : ""}
              </div>
            </article>`;
          }).join("")
        : '<p class="empty">Todavía no hay documentos compartidos.</p>';
    }

    async function uploadCalendarAttachment(event) {
      event.preventDefault();
      const input = $("#calendar-attachment-file");
      const file = input.files?.[0];
      const calendarId = state.selectedCalendarId;
      if (!file || !calendarId) return;
      if (file.size > 500 * 1024) {
        $("#calendar-attachment-error").textContent = "El archivo supera el límite gratuito de 500 KB.";
        return;
      }
      const button = $("#calendar-attachment-upload");
      button.disabled = true;
      $("#calendar-attachment-error").textContent = "";
      try {
        const attachmentRef = doc(collection(db, "calendars", calendarId, "attachments"));
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error || new Error("No se pudo leer el archivo."));
          reader.readAsDataURL(file);
        });
        if (dataUrl.length > 700000) {
          throw new Error("El archivo codificado supera el límite seguro de Firestore.");
        }
        await setDoc(attachmentRef, {
          name: file.name,
          size: file.size,
          contentType: file.type || "application/octet-stream",
          dataUrl,
          uploaderUid: state.user.uid,
          uploaderName: state.user.displayName || state.user.email,
          createdAt: serverTimestamp()
        });
        input.value = "";
      } catch (error) {
        console.error("No se pudo subir el documento.", error);
        $("#calendar-attachment-error").textContent = friendlyErrorMessage(error, "No se pudo subir el documento. Comprueba que sea menor de 500 KB y vuelve a intentarlo.");
      } finally {
        button.disabled = false;
      }
    }

    async function removeCalendarAttachment(attachmentId) {
      const item = state.attachments.find(entry => entry.id === attachmentId);
      if (!item) return;
      const confirmed = await showActionDialog({
        title: "Eliminar documento",
        message: `¿Eliminar «${item.name || "el documento"}»? Ya no estará disponible para los miembros.`,
        confirmLabel: "Eliminar",
        danger: true
      });
      if (!confirmed) return;
      try {
        await deleteDoc(doc(db, "calendars", state.selectedCalendarId, "attachments", item.id));
        showNotice(`Documento «${item.name || "Documento"}» eliminado correctamente.`, true);
      } catch (error) {
        console.error("No se pudo eliminar el documento.", error);
        $("#calendar-attachment-error").textContent = friendlyErrorMessage(error, "No se pudo eliminar el documento. Comprueba tu conexión y vuelve a intentarlo.");
      }
    }

    async function sendCalendarChatMessage(event) {
      event.preventDefault();
      const text = $("#calendar-chat-input").value.trim();
      const user = auth.currentUser;
      const calendarId = state.selectedCalendarId;
      if (!user || !calendarId || !text || text.length > 500) return;
      const button = $("#calendar-chat-send");
      const recipientUid = $("#chat-recipient").value;
      button.disabled = true;
      $("#calendar-chat-error").textContent = "";
      try {
        await user.getIdToken(true);
        if (recipientUid) {
          const recipient = state.members.find(member => member.uid === recipientUid);
          if (!recipient) throw new Error("El destinatario ya no pertenece a este calendario.");
          await addDoc(collection(db, "calendars", calendarId, "directMessages"), {
            senderUid: user.uid,
            senderName: user.displayName || user.email || "Usuario",
            recipientUid,
            recipientName: recipient.name || recipient.email || "Participante",
            participants: [user.uid, recipientUid],
            text,
            createdAt: serverTimestamp()
          });
        } else {
          await addDoc(collection(db, "calendars", calendarId, "chat"), {
            senderUid: user.uid,
            senderName: user.displayName || user.email || "Usuario",
            text,
            createdAt: serverTimestamp()
          });
        }
        $("#calendar-chat-input").value = "";
      } catch (error) {
        console.error(`No se pudo enviar el mensaje al chat del calendario ${calendarId}.`, error);
        $("#calendar-chat-error").textContent = friendlyErrorMessage(error, "No se pudo enviar el mensaje. Comprueba tu conexión y que sigues en el calendario.");
      } finally {
        button.disabled = false;
      }
    }

    async function updateChatMessage(messageId, isDirect, text) {
      const collectionName = isDirect ? "directMessages" : "chat";
      await updateDoc(doc(db, "calendars", state.selectedCalendarId, collectionName, messageId), {
        text,
        editedAt: serverTimestamp()
      });
    }

    async function removeChatMessage(messageId, isDirect) {
      const collectionName = isDirect ? "directMessages" : "chat";
      await deleteDoc(doc(db, "calendars", state.selectedCalendarId, collectionName, messageId));
    }

    async function toggleFeaturedChatMessage(message) {
      if (!canManage() || !state.selectedCalendarId) return;
      await updateDoc(doc(db, "calendars", state.selectedCalendarId, "chat", message.id), {
        featured: message.featured !== true,
        featuredBy: state.user.uid,
        featuredAt: serverTimestamp()
      });
    }

    async function handleChatMessageAction(event) {
      const editButton = event.target.closest(".edit-chat-message");
      const deleteButton = event.target.closest(".delete-chat-message");
      const featureButton = event.target.closest(".toggle-featured-message");
      if (!editButton && !deleteButton && !featureButton) return;
      const button = editButton || deleteButton || featureButton;
      const messageId = button.dataset.id;
      const isDirect = Boolean(state.directMessages.find(message => message.id === messageId));
      const message = (isDirect ? state.directMessages : state.chatMessages).find(item => item.id === messageId);
      const featuredMessage = state.featuredChatMessages.find(item => item.id === messageId);
      const targetMessage = message || featuredMessage;
      if (!targetMessage || (featureButton ? isDirect || !canManage() : targetMessage.senderUid !== state.user?.uid)) return;
      try {
        if (featureButton) {
          await toggleFeaturedChatMessage(targetMessage);
        } else if (editButton) {
          const updatedText = await showActionDialog({
            title: "Editar mensaje",
            message: "Modifica el texto del mensaje (hasta 500 caracteres).",
            confirmLabel: "Guardar",
            inputValue: message.text
          });
          if (updatedText === null) return;
          const text = updatedText.trim();
          if (!text || text.length > 500) {
            $("#calendar-chat-error").textContent = "El mensaje debe tener entre 1 y 500 caracteres.";
            return;
          }
          await updateChatMessage(messageId, isDirect, text);
        } else {
          const confirmed = await showActionDialog({
            title: "Eliminar mensaje",
            message: "¿Quieres eliminar este mensaje? No se puede deshacer.",
            confirmLabel: "Eliminar",
            danger: true
          });
          if (!confirmed) return;
          await removeChatMessage(messageId, isDirect);
          showNotice("Mensaje eliminado correctamente.", true);
        }
        $("#calendar-chat-error").textContent = "";
      } catch (error) {
        console.error("No se pudo modificar el mensaje del chat.", error);
        $("#calendar-chat-error").textContent = friendlyErrorMessage(error, "No se pudo modificar el mensaje. Comprueba que sigues en el calendario y vuelve a intentarlo.");
      }
    }

    function firestoreErrorText(operation, error) {
      let fallback = "No se pudieron cargar los datos. Comprueba tu conexión y vuelve a intentarlo.";
      if (operation.startsWith("openCalendar")) {
        fallback = "No se pudo abrir el calendario. Actualiza la página y vuelve a intentarlo.";
      } else if (operation.includes("availability")) {
        fallback = "No se pudo cargar la disponibilidad de este periodo.";
      } else if (operation.includes("participation")) {
        fallback = "No se pudo cargar el estado de participación de este periodo.";
      } else if (operation.includes("votes")) {
        fallback = "No se pudieron cargar los votos de este periodo.";
      } else if (operation.includes("roundRequests")) {
        fallback = "No se pudieron cargar las solicitudes para participar fuera de plazo.";
      } else if (operation.includes("selectionHistory")) {
        fallback = "No se pudo cargar el historial de fechas elegidas.";
      } else if (operation.includes("provisionalAvailability")) {
        fallback = "No se pudieron cargar tus marcas provisionales.";
      } else if (operation.includes("/members")) {
        fallback = "No se pudo cargar la lista de participantes del calendario.";
      } else if (operation.includes("/rounds")) {
        fallback = "No se pudieron cargar los periodos del calendario.";
      } else if (operation.startsWith("listenToCalendar")) {
        fallback = "No se pudieron cargar los datos del calendario.";
      }
      return friendlyErrorMessage(error, fallback);
    }

    function contextualFirestoreError(operation, error) {
      const contextualError = new Error(firestoreErrorText(operation, error));
      contextualError.code = error?.code || "operation-failed";
      return contextualError;
    }

    async function loadCalendars(knownCalendarId = "") {
      if (!state.user.email) throw new Error("La cuenta no comparte una dirección de correo.");
      const email = state.user.email.trim().toLowerCase();
      const calendarRefs = new Map();
      const memberQueryErrors = [];
      let memberQuerySucceeded = false;
      const membershipQueries = [
        ["correo normalizado", query(
          collectionGroup(db, "members"),
          where("email", "==", email)
        )],
        ["uid", query(
          collectionGroup(db, "members"),
          where("uid", "==", state.user.uid)
        )]
      ];
      for (const [queryLabel, membershipQuery] of membershipQueries) {
        try {
          const memberSnapshot = await getDocs(membershipQuery);
          memberQuerySucceeded = true;
          memberSnapshot.docs.forEach(memberDoc => {
            const calendarRef = memberDoc.ref.parent.parent;
            if (calendarRef) calendarRefs.set(calendarRef.id, calendarRef);
          });
        } catch (error) {
          memberQueryErrors.push({ queryLabel, error });
          if (error?.code === "permission-denied") {
            console.warn(`No se pudo completar collectionGroup(members) por ${queryLabel}; se usarán calendarios conocidos.`, error);
          } else {
            console.error(`loadCalendars: falló collectionGroup(members) por ${queryLabel}.`, error);
          }
        }
      }
      try {
        const ownedCalendars = await getDocs(query(
          collection(db, "calendars"),
          where("ownerUid", "==", state.user.uid)
        ));
        memberQuerySucceeded = true;
        ownedCalendars.docs.forEach(calendarDoc => {
          calendarRefs.set(calendarDoc.id, calendarDoc.ref);
        });
      } catch (error) {
        memberQueryErrors.push({ queryLabel: "calendarios propios", error });
        if (error?.code === "permission-denied") {
          console.warn("No se pudieron consultar los calendarios cuyo propietario eres; se usarán calendarios conocidos.", error);
        } else {
          console.error("loadCalendars: falló la consulta de calendarios propios.", error);
        }
      }
      state.calendars.forEach(calendar => {
        if (calendar.id) calendarRefs.set(calendar.id, doc(db, "calendars", calendar.id));
      });
      const cachedCalendarIds = readCachedCalendarIds(state.user.uid);
      cachedCalendarIds.forEach(calendarId => calendarRefs.set(calendarId, doc(db, "calendars", calendarId)));
      if (knownCalendarId) {
        calendarRefs.set(knownCalendarId, doc(db, "calendars", knownCalendarId));
      }
      const calendars = [];
      const verifiedCalendarIds = new Set();
      let calendarReadError = null;
      for (const [calendarId, calendarRef] of calendarRefs) {
        try {
          const memberSnapshot = await getDoc(doc(db, "calendars", calendarId, "members", state.user.uid));
          if (!memberSnapshot.exists()) verifiedCalendarIds.add(calendarId);
          const calendarSnapshot = await getDoc(calendarRef);
          verifiedCalendarIds.add(calendarId);
          if (!calendarSnapshot.exists()) continue;
          const calendarData = calendarSnapshot.data();
          const isOwner = calendarData.ownerUid === state.user.uid;
          if (!memberSnapshot.exists() && !isOwner) continue;
          calendars.push({
            id: calendarSnapshot.id,
            ...calendarData,
            role: memberSnapshot.exists() ? memberSnapshot.data().role : "owner"
          });
        } catch (error) {
          if (calendarId === knownCalendarId) {
            throw contextualFirestoreError("loadCalendars (calendario recién creado)", error);
          }
          console.error(`loadCalendars: no se pudo leer el calendario ${calendarId}.`, error);
          if (!calendarReadError) calendarReadError = { calendarId, error };
        }
      }
      if (calendarReadError) {
        console.error(`No se pudo recuperar el calendario conocido ${calendarReadError.calendarId}.`, calendarReadError.error);
      }
      if (!memberQuerySucceeded && calendars.length === 0 && knownCalendarId &&
          !calendars.some(calendar => calendar.id === knownCalendarId)) {
        const error = memberQueryErrors[0]?.error || new Error("No se encontró la membresía del calendario recién creado.");
        throw contextualFirestoreError("loadCalendars (calendario recién creado)", error);
      }
      const loadedById = new Map(calendars.filter(Boolean).map(calendar => [calendar.id, calendar]));
      state.calendars.forEach(calendar => {
        if (!loadedById.has(calendar.id) && !verifiedCalendarIds.has(calendar.id)) {
          loadedById.set(calendar.id, calendar);
        }
      });
      state.calendars = [...loadedById.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), "es"));
      writeCachedCalendarIds(state.user.uid, state.calendars.map(calendar => calendar.id));
      subscribeGoogleCalendarRounds();
      const memberSearchDenied = !memberQuerySucceeded
        && memberQueryErrors.some(item => item.error?.code === "permission-denied");
      setDashboardNotice(memberSearchDenied
        ? calendars.length || cachedCalendarIds.length
          ? "Firestore rechazó una parte de la consulta de membresías. Conservamos los calendarios conocidos; despliega las reglas actuales y vuelve a cargar la página."
          : "Firestore rechazó la consulta de tus membresías y no hay calendarios locales guardados. Comprueba que las reglas actuales estén desplegadas en el proyecto configurador-rol."
        : "");
      renderDashboard();
      await loadInvites();
      await loadLinkRequest();
    }

    function renderDashboard() {
      $("#calendar-list").innerHTML = state.calendars.length
        ? state.calendars.map(calendar => `
          <article class="calendar-tile">
            <div><h3>${escapeHtml(calendar.name || "Calendario")}</h3><p>${escapeHtml(eventLabel(calendar))} · ${escapeHtml(calendar.ownerName || "Grupo")}</p></div>
            <span class="role">${roleLabel(calendar.role)}</span>
            <button class="button primary open-calendar" type="button" data-calendar="${escapeHtml(calendar.id)}">Abrir calendario</button>
            <button class="button danger calendar-membership-action" type="button" data-calendar="${escapeHtml(calendar.id)}">${calendar.ownerUid === state.user?.uid ? "Eliminar calendario" : "Salir del calendario"}</button>
          </article>`).join("")
        : '<div class="panel side-section empty">Todavía no tienes calendarios. Crea uno o acepta una invitación.</div>';
      $("#calendar-list").querySelectorAll(".open-calendar").forEach(button => {
        button.addEventListener("click", async () => {
          try {
            await openCalendar(button.dataset.calendar);
          } catch (error) {
            console.error("openCalendar: no se pudo abrir el calendario.", error);
            showError(firestoreErrorText("openCalendar", error));
          }
        });
      });
      $("#calendar-list").querySelectorAll(".calendar-membership-action").forEach(button => {
        button.addEventListener("click", () => deleteCalendar(button.dataset.calendar, true, button));
      });
    }

    function readCachedCalendarIds(uid) {
      try {
        const cached = JSON.parse(localStorage.getItem(`calendarIds:${uid}`) || "[]");
        return Array.isArray(cached) ? cached.filter(id => typeof id === "string" && id.length > 0) : [];
      } catch (error) {
        console.warn("No se pudo leer la lista local de calendarios conocidos.", error);
        return [];
      }
    }

    function writeCachedCalendarIds(uid, calendarIds) {
      try {
        localStorage.setItem(`calendarIds:${uid}`, JSON.stringify([...new Set(calendarIds)]));
      } catch (error) {
        console.warn("No se pudo guardar la lista local de calendarios conocidos.", error);
      }
    }

    async function loadInvites() {
      if (!state.user.email) return;
      try {
        const email = state.user.email.trim().toLowerCase();
        const snapshot = await getDocs(query(
          collectionGroup(db, "invitations"),
          where("email", "==", email),
          where("status", "==", "pending")
        ));
        const invites = await Promise.all(snapshot.docs.map(async inviteDoc => {
          const calendarRef = inviteDoc.ref.parent.parent;
          if (!calendarRef) return null;
          const [calendarSnapshot, requestSnapshot] = await Promise.all([
            getDoc(calendarRef),
            getDoc(doc(db, "calendars", calendarRef.id, "accessRequests", state.user.uid))
          ]);
          if (!calendarSnapshot.exists()) return null;
          return {
            id: inviteDoc.id, ref: inviteDoc.ref, ...inviteDoc.data(),
            calendarId: calendarRef.id, calendarName: calendarSnapshot.data().name,
            requestStatus: requestSnapshot.exists() ? requestSnapshot.data().status : ""
          };
        }));
        state.invites = invites.filter(invite =>
          invite && !state.calendars.some(calendar => calendar.id === invite.calendarId)
        );
        renderInvites();
        if (!$("#dashboard-notice").textContent) setDashboardNotice("");
      } catch (error) {
        if (error?.code === "permission-denied") {
          console.warn("No se pudieron consultar las invitaciones; el resto del panel seguirá disponible.", error);
          setDashboardNotice("No se pudieron comprobar las invitaciones. Tus calendarios siguen disponibles; inténtalo de nuevo más tarde.");
        } else {
          console.error("loadInvites: falló la consulta o lectura de invitaciones.", error);
          setDashboardNotice("No se pudieron actualizar las invitaciones. El resto del panel sigue disponible.");
        }
        renderInvites();
      }
    }

    function renderInvites() {
      $("#invites-section").classList.toggle("hidden", state.invites.length === 0);
      $("#invites-list").innerHTML = state.invites.map((invite, index) => `
        <div class="pending-item"><div><strong>${escapeHtml(invite.calendarName)}</strong><p>Rol: ${roleLabel(invite.role)}</p></div>
        ${invite.requestStatus === "pending"
          ? '<button class="button" type="button" disabled>Solicitud pendiente</button>'
          : `<button class="button primary accept-invite" type="button" data-index="${index}">${invite.requestStatus === "rejected" ? "Volver a solicitar acceso" : "Solicitar acceso"}</button>`}</div>`).join("");
      $("#invites-list").querySelectorAll(".accept-invite").forEach(button => {
        button.addEventListener("click", () => requestInviteAccess(state.invites[Number(button.dataset.index)]));
      });
    }

    async function requestInviteAccess(invite) {
      try {
        const requestRef = doc(db, "calendars", invite.calendarId, "accessRequests", state.user.uid);
        const existingRequest = await getDoc(requestRef);
        const requestData = {
          uid: state.user.uid, email: state.user.email.trim().toLowerCase(),
          name: state.user.displayName || state.user.email, status: "pending",
          requestedAt: serverTimestamp()
        };
        if (existingRequest.exists()) {
          if (existingRequest.data().status === "pending") {
            invite.requestStatus = "pending";
            renderInvites();
            return;
          }
          if (existingRequest.data().status !== "rejected") {
            throw new Error("La solicitud de acceso ya fue resuelta. Actualiza tus calendarios para comprobar el resultado.");
          }
          await updateDoc(requestRef, {
            status: "pending", requestedAt: serverTimestamp(),
            notificationSentAt: null, decisionNoticeSentAt: null
          });
        } else {
          await setDoc(requestRef, requestData);
        }
        invite.requestStatus = "pending";
        renderInvites();
        setDashboardNotice(`Solicitud enviada para «${invite.calendarName}». El propietario o un moderador debe aprobarla.`);
      } catch (error) {
        console.error("No se pudo solicitar acceso mediante la invitación.", error);
        showError(friendlyErrorMessage(error, "No se pudo solicitar acceso. Inicia sesión con el correo al que enviaron la invitación e inténtalo de nuevo."));
      }
    }

    async function loadLinkRequest() {
      state.linkRequestUnsubscribe?.();
      state.linkRequestUnsubscribe = null;
      const requestButton = $("#request-access-button");
      requestButton.disabled = false;
      requestButton.textContent = "Pedir acceso al propietario";
      const calendarId = new URLSearchParams(location.search).get("calendar");
      if (!calendarId || state.calendars.some(calendar => calendar.id === calendarId)) {
        $("#link-request-section").classList.add("hidden");
        return;
      }
      try {
        const calendarSnapshot = await getDoc(doc(db, "calendars", calendarId));
        if (!calendarSnapshot.exists() || calendarSnapshot.data().linkEnabled !== true) {
          $("#link-request-section").classList.add("hidden");
          return;
        }
        const calendar = calendarSnapshot.data();
        $("#link-calendar-label").textContent = `Solicita unirte a «${calendar.name}». El propietario o un moderador tendrá que aprobar la solicitud.`;
        $("#link-request-section").classList.remove("hidden");
        const requestRef = doc(db, "calendars", calendarId, "accessRequests", state.user.uid);
        const userUid = state.user.uid;
        let approvalRefreshStarted = false;
        state.linkRequestUnsubscribe = onSnapshot(requestRef, snapshot => {
          if (state.user?.uid !== userUid || !snapshot.exists()) return;
          const status = snapshot.data().status;
          if (status === "pending") {
            $("#link-calendar-label").textContent = "Solicitud enviada. Espera la aprobación del propietario o un moderador.";
            requestButton.disabled = true;
            return;
          }
          if (status === "rejected") {
            $("#link-calendar-label").textContent = "La solicitud fue rechazada. Puedes volver a solicitar acceso.";
            requestButton.disabled = false;
            requestButton.textContent = "Volver a solicitar acceso";
            return;
          }
          if (status !== "approved" || approvalRefreshStarted) return;
          approvalRefreshStarted = true;
          requestButton.disabled = true;
          requestButton.textContent = "Acceso aprobado";
          $("#link-calendar-label").textContent = "Solicitud aprobada. Actualizando tus calendarios…";
          void (async () => {
            try {
              const [memberSnapshot, updatedCalendarSnapshot] = await Promise.all([
                getDoc(doc(db, "calendars", calendarId, "members", userUid)),
                getDoc(doc(db, "calendars", calendarId))
              ]);
              if (state.user?.uid !== userUid) return;
              if (!memberSnapshot.exists() || !updatedCalendarSnapshot.exists()) {
                throw new Error("La solicitud figura como aprobada, pero todavía no se encuentra la membresía del calendario.");
              }
              const joinedCalendar = {
                id: calendarId,
                ...updatedCalendarSnapshot.data(),
                role: memberSnapshot.data().role
              };
              state.calendars = [
                ...state.calendars.filter(item => item.id !== calendarId),
                joinedCalendar
              ].sort((a, b) => String(a.name).localeCompare(String(b.name), "es"));
              writeCachedCalendarIds(userUid, state.calendars.map(item => item.id));
              subscribeGoogleCalendarRounds();
              renderDashboard();
              $("#link-request-section").classList.add("hidden");
              setDashboardNotice(`Solicitud aprobada. «${calendar.name}» ya está disponible en tus calendarios.`);
            } catch (error) {
              console.error(`Se aprobó la solicitud de acceso a ${calendarId}, pero no se pudo actualizar la lista de calendarios.`, error);
              showError(friendlyErrorMessage(error, "Tu solicitud fue aprobada, pero no se pudo actualizar la página. Vuelve a cargarla para entrar al calendario."));
            }
          })();
        }, error => {
          console.error(`No se pudo seguir el estado de la solicitud de acceso a ${calendarId}.`, error);
          $("#link-calendar-label").textContent = friendlyErrorMessage(error, "No se pudo actualizar el estado de la solicitud. Recarga la página para comprobarlo.");
        });
        requestButton.onclick = async () => {
          try {
            const previousRequest = await getDoc(requestRef);
            const request = {
              uid: state.user.uid, email: state.user.email.trim().toLowerCase(),
              name: state.user.displayName || state.user.email,
              status: "pending", requestedAt: serverTimestamp()
            };
            if (previousRequest.exists()) {
              if (previousRequest.data().status === "pending") {
                $("#link-calendar-label").textContent = "Ya hay una solicitud pendiente. Espera la respuesta del propietario o un moderador.";
                $("#request-access-button").disabled = true;
                return;
              }
              await updateDoc(requestRef, {
                status: "pending", requestedAt: serverTimestamp(),
                notificationSentAt: null, decisionNoticeSentAt: null
              });
            } else {
              await setDoc(requestRef, request);
            }
            $("#link-calendar-label").textContent = "Solicitud enviada. Espera la aprobación del propietario o un moderador.";
            requestButton.disabled = true;
            setDashboardNotice("Solicitud enviada y pendiente. El propietario o un moderador debe aceptarla.");
          } catch (error) {
            console.error("No se pudo solicitar acceso.", error);
            showError(friendlyErrorMessage(error, "No se pudo enviar la solicitud. Comprueba tu conexión y vuelve a intentarlo."));
          }
        };
      } catch (error) {
        console.error("No se pudo abrir el enlace del calendario.", error);
        showError(friendlyErrorMessage(error, "No se pudo consultar este enlace. Comprueba que esté completo o pide uno nuevo."));
      }
    }

    function withTimeout(promise, operation, timeoutMs = 12000) {
      let timeoutId;
      const timeout = new Promise((_, reject) => {
        timeoutId = window.setTimeout(() => {
          const error = new Error(`${operation} superó el límite de ${timeoutMs / 1000} segundos.`);
          error.code = "timeout";
          reject(error);
        }, timeoutMs);
      });
      return Promise.race([promise, timeout]).finally(() => window.clearTimeout(timeoutId));
    }

    async function createCalendar(event) {
      event.preventDefault();
      const name = $("#new-calendar-name").value.trim();
      const finalDateCount = Number($("#new-final-date-count").value);
      if (!Number.isInteger(finalDateCount) || finalDateCount < 1 || finalDateCount > 31) {
        $("#calendar-error").textContent = "El número de fechas finales debe estar entre 1 y 31.";
        $("#new-final-date-count").focus();
        return;
      }
      const eventType = $("#new-event-type").value;
      const eventName = $("#new-event-name").value.trim();
      const recurrence = $("#new-recurrence").value;
      const onceDate = $("#new-once-date").value;
      const customMode = $("#custom-mode").value;
      const customFirstDate = $("#custom-first-date").value;
      const customInterval = Number($("#custom-interval").value);
      const customCount = Number($("#custom-count").value);
      const customCycleEnabled = $("#custom-cycle-enabled").checked;
      const monthlyCycleDay = customCycleEnabled
        ? Number($("#monthly-cycle-day").value)
        : 1;
      const weeklyCycleWeekday = customCycleEnabled
        ? Number($("#weekly-cycle-weekday").value)
        : 1;
      if (recurrence === "monthly" && (!Number.isInteger(monthlyCycleDay) || monthlyCycleDay < 1 || monthlyCycleDay > 31)) {
        errorElement.textContent = "El día de inicio mensual debe estar entre 1 y 31.";
        $("#monthly-cycle-day").focus();
        return;
      }
      const customDates = [...new Set($("#custom-dates").value.split(/\n|,/).map(value => value.trim()).filter(Boolean))]
        .sort();
      let periodDays = recurrence === "custom" ? 30 : 0;
      const errorElement = $("#calendar-error");
      const nameInput = $("#new-calendar-name");
      const eventNameInput = $("#new-event-name");
      const periodInput = recurrence === "once" ? $("#new-once-date") : $("#custom-first-date");
      errorElement.textContent = "";
      if (!state.user?.uid || !state.user.email) {
        errorElement.textContent = "Inicia sesión con una cuenta que tenga correo para crear un calendario.";
        return;
      }
      nameInput.value = name;
      if (!name) {
        errorElement.textContent = "El nombre del calendario es obligatorio.";
        nameInput.focus();
        return;
      }
      if (name.length < 2) {
        errorElement.textContent = "El nombre debe tener al menos 2 caracteres.";
        nameInput.focus();
        return;
      }
      if (eventType === "custom" && eventName.length < 2) {
        errorElement.textContent = eventName
          ? "El tipo personalizado debe tener al menos 2 caracteres."
          : "El nombre del tipo personalizado es obligatorio.";
        eventNameInput.focus();
        return;
      }
      if (recurrence === "once" && !onceDate) {
        errorElement.textContent = "Selecciona la fecha de la quedada.";
        periodInput.focus();
        return;
      }
      if (recurrence === "custom" && customMode === "dates") {
        if (!customDates.length || customDates.some(value => !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
          errorElement.textContent = "Introduce al menos una fecha válida en formato AAAA-MM-DD.";
          $("#custom-dates").focus();
          return;
        }
      } else if (recurrence === "custom") {
        if (!customFirstDate) {
          errorElement.textContent = "Selecciona la primera fecha.";
          $("#custom-first-date").focus();
          return;
        }
        if (!Number.isInteger(customInterval) || customInterval < 1 || customInterval > 366) {
          errorElement.textContent = "El intervalo debe ser de 1 a 366 días.";
          $("#custom-interval").focus();
          return;
        }
        if (!Number.isInteger(customCount) || customCount < 2 || customCount > 52) {
          errorElement.textContent = "El número de repeticiones debe ser de 2 a 52.";
          $("#custom-count").focus();
          return;
        }
      }
      const submitButton = $("#calendar-form button[type='submit']");
      let calendarCreated = false;
      submitButton.disabled = true;
      submitButton.textContent = "Creando…";
      try {
        const calendarRef = doc(collection(db, "calendars"));
        let configuredCustomDates = customDates;
        if (recurrence === "custom" && customMode !== "dates") {
          configuredCustomDates = [];
          const first = parseDate(customFirstDate);
          for (let index = 0; index < customCount; index += 1) {
            const date = new Date(first);
            date.setUTCDate(date.getUTCDate() + index * customInterval);
            configuredCustomDates.push(dateKey(date));
          }
        }
        if (recurrence === "once") configuredCustomDates = [onceDate];
        if (recurrence === "custom" && customMode === "dates") {
          periodDays = customDates.length;
        } else if (recurrence === "custom") {
          periodDays = configuredCustomDates.length;
        }
        const recurrenceConfig = {
          recurrence,
          periodDays,
          customMode: recurrence === "custom" ? customMode : "once",
          customDates: recurrence === "once" ? [onceDate] : configuredCustomDates,
          customInterval: recurrence === "custom" ? customInterval : 0,
          customCount: recurrence === "custom" ? customCount : 0,
          monthlyCycleDay: recurrence === "monthly" ? monthlyCycleDay : 1,
          weeklyCycleWeekday: recurrence === "weekly" ? weeklyCycleWeekday : 1
        };
        let initialSpec = recurrence === "once"
          ? {
              roundId: `once_${onceDate}`, periodStartDate: onceDate,
              startDate: onceDate, endDate: onceDate, recurrence
            }
          : periodSpec(recurrenceConfig, recurrence === "custom" && customMode !== "dates"
              ? customFirstDate
              : dateKey(new Date()));
        let deadline = defaultDeadline(initialSpec.startDate, initialSpec.endDate, recurrence, initialSpec.periodStartDate);
        if (recurrence === "monthly" || recurrence === "weekly") {
          deadline = initialPeriodDeadline(deadline, initialSpec.endDate);
        }
        const initialRoundRef = doc(db, "calendars", calendarRef.id, "rounds", initialSpec.roundId);
        const batch = writeBatch(db);
        batch.set(calendarRef, {
          name, ownerUid: state.user.uid, ownerName: state.user.displayName || state.user.email,
          eventType, eventName: eventType === "custom" ? eventName : "",
          recurrence,
          finalDateCount,
          periodDays: periodDays || 0,
          customMode: recurrenceConfig.customMode,
          customDates: recurrenceConfig.customDates,
          customInterval: recurrenceConfig.customInterval,
          customCount: recurrenceConfig.customCount,
          monthlyCycleDay: recurrenceConfig.monthlyCycleDay,
          weeklyCycleWeekday: recurrenceConfig.weeklyCycleWeekday,
          memberCount: 1,
          createdAt: serverTimestamp(), linkEnabled: false, previousDays: 0, nextDays: 0, extraDates: []
        });
        batch.set(initialRoundRef, {
          ...initialSpec, deadlineAt: deadline, status: "open", createdAt: serverTimestamp(),
          createdBy: state.user.uid, selectedDates: [], selectionLog: [], completedUids: [],
          dateVotingExpiresAt: dateVotingExpirationMap(initialSpec.startDate, initialSpec.endDate),
          unlockedPastDates: []
        });
        batch.set(doc(db, "calendars", calendarRef.id, "members", state.user.uid), {
          uid: state.user.uid, email: state.user.email.trim().toLowerCase(),
          name: state.user.displayName || state.user.email, role: "owner", joinedAt: serverTimestamp()
        });
        await withTimeout(batch.commit(), "Guardar el calendario y sus datos iniciales");
        calendarCreated = true;
        await withTimeout(loadCalendars(calendarRef.id), "Actualizar la lista de calendarios");
        await withTimeout(openCalendar(calendarRef.id, { preserveError: true }), "Abrir el calendario creado");
        $("#calendar-dialog").close();
      } catch (error) {
        console.error("No se pudo crear el calendario.", error);
        errorElement.textContent = calendarCreated
          ? `El calendario se creó, pero no se pudo terminar de abrir o actualizar. ${friendlyErrorMessage(error, "Actualiza la página para ver si aparece en tu lista.")}`
          : friendlyErrorMessage(error, "No se pudo crear el calendario. Comprueba los datos e inténtalo de nuevo.");
      } finally {
        submitButton.disabled = false;
        submitButton.textContent = "Crear";
      }
    }

    function loadQrLibrary() {
      if (window.QRCode) return Promise.resolve(window.QRCode);
      if (!qrLibraryPromise) {
        qrLibraryPromise = (async () => {
          const sources = [
            "https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js",
            "https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js"
          ];
          let lastError;
          for (const source of sources) {
            try {
              await new Promise((resolve, reject) => {
                const script = document.createElement("script");
                script.src = source;
                script.async = true;
                script.onload = () => window.QRCode
                  ? resolve()
                  : reject(new Error("La biblioteca QR se cargó sin inicializar."));
                script.onerror = () => reject(new Error("No se pudo cargar la biblioteca para generar el QR."));
                document.head.append(script);
              });
              return window.QRCode;
            } catch (error) {
              lastError = error;
            }
          }
          throw lastError || new Error("No se pudo cargar la biblioteca para generar el QR.");
        })().catch(error => {
          qrLibraryPromise = null;
          throw error;
        });
      }
      return qrLibraryPromise;
    }

    async function generateCalendarQr() {
      const message = $("#qr-message");
      const shareUrl = $("#share-link").value.trim();
      message.textContent = "";
      if (!state.calendar?.linkEnabled) {
        message.textContent = "Activa «Permitir solicitudes de acceso con enlace»; se habilita al instante.";
        return;
      }
      if (!shareUrl) {
        message.textContent = "No hay un enlace de calendario para convertir en QR.";
        return;
      }
      const button = $("#generate-qr");
      button.disabled = true;
      button.textContent = "Generando…";
      try {
        const QRCode = await loadQrLibrary();
        const container = $("#qr-code");
        container.replaceChildren();
        new QRCode(container, {
          text: shareUrl,
          width: 200,
          height: 200,
          colorDark: "#0f172a",
          colorLight: "#ffffff",
          correctLevel: QRCode.CorrectLevel.M
        });
        message.textContent = location.hostname === "localhost" || location.hostname === "127.0.0.1"
          ? "QR generado. Este enlace usa localhost y solo funcionará en este ordenador; despliega la app para compartirlo con otras personas."
          : "QR generado. Escanéalo para abrir el calendario y solicitar acceso.";
      } catch (error) {
        console.error("No se pudo generar el código QR.", error);
        message.textContent = friendlyErrorMessage(error, "No se pudo crear el código para compartir. Vuelve a intentarlo.");
      } finally {
        button.disabled = false;
        button.textContent = "Generar código QR";
      }
    }

    async function generateInviteQr() {
      const message = $("#invite-qr-message");
      const shareUrl = $("#invite-share-link").value.trim();
      message.textContent = "";
      if (!state.calendar?.linkEnabled) {
        message.textContent = "El enlace aún no está habilitado. Pide al propietario o a un moderador que lo active.";
        return;
      }
      if (!shareUrl) {
        message.textContent = "No hay un enlace disponible para generar el QR.";
        return;
      }
      const button = $("#invite-generate-qr");
      button.disabled = true;
      button.textContent = "Generando…";
      try {
        const QRCode = await loadQrLibrary();
        const container = $("#invite-qr-code");
        container.replaceChildren();
        new QRCode(container, {
          text: shareUrl,
          width: 200,
          height: 200,
          colorDark: "#0f172a",
          colorLight: "#ffffff",
          correctLevel: QRCode.CorrectLevel.M
        });
        message.textContent = "QR generado. Escanéalo para abrir el calendario y solicitar acceso.";
      } catch (error) {
        console.error("No se pudo generar el código QR de invitación.", error);
        message.textContent = friendlyErrorMessage(error, "No se pudo crear el código para compartir.");
      } finally {
        button.disabled = false;
        button.textContent = "Generar código QR";
      }
    }

    function refreshInviteShareControls() {
      const enabled = state.calendar?.linkEnabled === true;
      const shareUrl = `${location.origin}${location.pathname}?calendar=${encodeURIComponent(state.selectedCalendarId)}`;
      $("#invite-share-link").value = shareUrl;
      $("#invite-share-link").disabled = false;
      $("#invite-copy-link").disabled = !enabled;
      $("#invite-generate-qr").disabled = !enabled;
      $("#invite-link-share-help").textContent = enabled
        ? "Enlace habilitado. Cualquier participante puede compartirlo; las solicitudes requieren aprobación."
        : "El enlace aún no está habilitado. Pide al propietario o a un moderador que active las solicitudes por enlace.";
      if (!enabled) {
        $("#invite-qr-code").replaceChildren();
        $("#invite-qr-message").textContent = "El enlace aún no está habilitado. Pide al propietario o a un moderador que lo active.";
      }
      return enabled;
    }

    function firstDateToDisplay() {
      return state.round ? parseDate(state.round.startDate) : utcMonthStart();
    }

    function lastDateToDisplay() {
      return state.round ? parseDate(state.round.endDate) : new Date();
    }

    function availabilityQueryBounds() {
      return { start: state.round?.startDate || "", end: state.round?.endDate || "" };
    }

    function listenToCalendar() {
      unsubscribeCalendar();
      const calendarId = state.selectedCalendarId;
      subscribeCalendarChat(calendarId);
      subscribeCalendarAttachments(calendarId);
      const calendarRef = doc(db, "calendars", calendarId);
      state.unsubscribe.push(onSnapshot(calendarRef, snapshot => {
        if (!snapshot.exists()) {
          showError("Este calendario ya no existe.");
          return;
        }
        const previousSignature = settingsSignature(state.calendar);
        state.calendar = { id: snapshot.id, ...snapshot.data() };
        state.extraDates = Array.isArray(state.calendar.extraDates) ? state.calendar.extraDates : [];
        const nextSignature = settingsSignature(state.calendar);
        $("#calendar-name").textContent = state.calendar.name;
        $("#month-title").textContent = eventLabel(state.calendar);
        $("#my-role").textContent = state.role === "owner" ? "Propietario" : state.role === "moderator" ? "Moderador" : "Participante";
        $("#manage-calendar-button").classList.toggle("hidden", !canManage());
        const isOwner = state.calendar.ownerUid === state.user?.uid;
        $("#delete-calendar-button").textContent = isOwner ? "Eliminar este calendario" : "Salir del calendario";
        $("#delete-calendar-help").textContent = isOwner
          ? "Se borrará para todos junto con sus marcas, mensajes, documentos e invitaciones."
          : "Saldrás del calendario y dejará de aparecer en tu cuenta. El resto de miembros conservará el calendario.";
        $("#create-round").classList.toggle("hidden", !canManage() || state.calendar.recurrence === "once" || state.calendar.recurrence === "custom");
        if ($("#invite-dialog").open) refreshInviteShareControls();
        if (previousSignature !== nextSignature) subscribeMonthData();
        scheduleCalendarDraw();
      }, error => {
        console.error(`listenToCalendar: falló calendars/${calendarId} onSnapshot.`, error);
        showError(firestoreErrorText(`listenToCalendar (calendars/${calendarId})`, error));
        setSync("Error de sincronización", "error");
      }));

      state.unsubscribe.push(onSnapshot(collection(db, "calendars", calendarId, "members"), snapshot => {
        state.members = snapshot.docs.map(memberDoc => ({ id: memberDoc.id, ...memberDoc.data() }));
        const current = currentMembership();
        if (!current) {
          showError("Ya no tienes acceso a este calendario.");
          backToCalendars();
          return;
        }
        state.role = current.role;
        $("#invite-members-button").classList.toggle("hidden", !state.members.some(member => member.uid === state.user?.uid));
        renderCalendarChat();
        scheduleCalendarDraw();
        if (canManage() && $("#manage-dialog").open) renderManagementLists();
      }, error => {
        console.error(`listenToCalendar: falló calendars/${calendarId}/members onSnapshot.`, error);
        showError(firestoreErrorText(`listenToCalendar (calendars/${calendarId}/members)`, error));
      }));

      state.unsubscribe.push(onSnapshot(query(
        collection(db, "calendars", calendarId, "accessRequests"),
        where("status", "==", "pending")
      ), snapshot => {
        if (!canManage()) return;
        const pending = snapshot.docs.map(requestDoc => ({ id: requestDoc.id, ...requestDoc.data() }));
        const previousIds = new Set(state.requests.map(request => request.id));
        const newRequests = pending.filter(request => !previousIds.has(request.id));
        state.requests = pending;
        $("#manage-calendar-button").textContent = pending.length
          ? `Gestionar (${pending.length})`
          : "Gestionar";
        if (newRequests.length) {
          showError(`${newRequests.length === 1 ? "Nueva solicitud de acceso pendiente" : `${newRequests.length} nuevas solicitudes de acceso pendientes`}. Revisa las solicitudes como moderador.`);
        }
        if ($("#manage-dialog").open) renderManagementLists();
      }, error => {
        console.error(`listenToCalendar: falló calendars/${calendarId}/accessRequests onSnapshot.`, error);
      }));

      state.unsubscribe.push(onSnapshot(query(
        collection(db, "calendars", calendarId, "rounds"),
        orderBy("startDate", "desc"),
        limit(100)
      ), snapshot => {
        state.rounds = snapshot.docs.map(roundDoc => ({ id: roundDoc.id, ...roundDoc.data() }))
          .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
        const preferred = periodSpec(state.calendar);
        const activeRound = state.rounds.find(round => round.roundId === preferred.roundId)
          || state.rounds.filter(round => round.startDate <= dateKey(new Date())).slice(-1)[0]
          || state.rounds[0]
          || null;
        if (!state.round || !state.rounds.some(round => round.roundId === state.round.roundId)) {
          state.round = activeRound;
          subscribeMonthData();
        } else {
          state.round = state.rounds.find(round => round.roundId === state.round.roundId);
          scheduleCalendarDraw();
        }
        if (state.round && canManage()) ensureRoundDatePolicy(state.round);
        renderRoundPicker();
        if (!activeRound && canManage()) createInitialRound();
      }, error => {
        console.error(`listenToCalendar: falló calendars/${calendarId}/rounds onSnapshot.`, error);
        showError(firestoreErrorText(`listenToCalendar (calendars/${calendarId}/rounds)`, error));
      }));
    }

    async function createInitialRound() {
      if (!state.calendar || !canManage()) return;
      const spec = periodSpec(state.calendar);
      let deadlineAt = defaultDeadline(spec.startDate, spec.endDate, spec.recurrence, spec.periodStartDate);
      if (spec.recurrence === "monthly" || spec.recurrence === "weekly") {
        deadlineAt = initialPeriodDeadline(deadlineAt, spec.endDate);
      }
      try {
        await setDoc(doc(db, "calendars", state.selectedCalendarId, "rounds", spec.roundId), {
          ...spec, deadlineAt, status: "open", createdAt: serverTimestamp(),
          createdBy: state.user.uid, selectedDates: [], selectionLog: [], completedUids: [],
          dateVotingExpiresAt: dateVotingExpirationMap(spec.startDate, spec.endDate),
          unlockedPastDates: []
        }, { merge: true });
      } catch (error) {
        console.error("No se pudo crear el primer periodo.", error);
        showError(friendlyErrorMessage(error, "No se pudo preparar el primer periodo. Actualiza la página e inténtalo de nuevo."));
      }
    }

    function renderRoundPicker() {
      const picker = $("#round-picker");
      picker.classList.toggle("hidden", state.rounds.length < 2);
      picker.innerHTML = state.rounds.map(round =>
        `<option value="${escapeHtml(round.roundId)}" ${round.roundId === state.round?.roundId ? "selected" : ""}>${escapeHtml(dateRange(round.startDate, round.endDate))}${round.status === "closed" ? " · histórico" : ""}</option>`
      ).join("");
      $("#previous-round").disabled = !state.round || state.rounds.findIndex(round => round.roundId === state.round.roundId) <= 0;
      const index = state.rounds.findIndex(round => round.roundId === state.round?.roundId);
      $("#next-round").disabled = index < 0 || index >= state.rounds.length - 1;
    }

    function selectRound(roundId) {
      const round = state.rounds.find(item => item.roundId === roundId);
      if (!round) return;
      state.round = round;
      subscribeMonthData();
      renderRoundPicker();
      scheduleCalendarDraw();
      if (canManage()) ensureRoundDatePolicy(round);
    }

    function nextSpecForCreation() {
      if (state.round) {
        const next = nextRoundSpec();
        if (next) return next;
      }
      return periodSpec(state.calendar);
    }

    function openRoundCreation() {
      const spec = nextSpecForCreation();
      if (!spec) return;
      state.pendingRoundSpec = spec;
      $("#round-start").value = spec.startDate;
      $("#round-end").value = spec.endDate;
      const deadline = defaultDeadline(spec.startDate, spec.endDate, spec.recurrence, spec.periodStartDate);
      $("#round-deadline").value = `${dateKey(deadline)}T${String(deadline.getUTCHours()).padStart(2, "0")}:${String(deadline.getUTCMinutes()).padStart(2, "0")}`;
      $("#round-error").textContent = "";
      $("#round-dialog").showModal();
    }

    async function createRound(event) {
      event.preventDefault();
      const startDate = $("#round-start").value;
      const endDate = $("#round-end").value;
      const deadlineInput = $("#round-deadline").value;
      if (!startDate || !endDate || startDate > endDate || !deadlineInput) {
        $("#round-error").textContent = "Revisa las fechas de inicio, fin y cierre.";
        return;
      }
      const start = parseDate(startDate);
      const end = parseDate(endDate);
      if ((end.getTime() - start.getTime()) / 86400000 > 365) {
        $("#round-error").textContent = "Un periodo no puede superar 366 días; divídelo en varios periodos.";
        return;
      }
      const deadlineAt = new Date(`${deadlineInput}:00Z`);
      if (deadlineAt < start || deadlineAt > new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() + 1))) {
        $("#round-error").textContent = "El cierre debe estar dentro del periodo.";
        return;
      }
      const recurrence = state.calendar.recurrence || "monthly";
      const spec = state.pendingRoundSpec || periodSpec(state.calendar, startDate);
      const roundId = spec.roundId;
      if (state.rounds.some(round => round.roundId === roundId)) {
        $("#round-error").textContent = "Ese periodo ya existe; selecciónalo en el historial.";
        return;
      }
      try {
        await setDoc(doc(db, "calendars", state.selectedCalendarId, "rounds", roundId), {
          roundId, periodStartDate: spec.periodStartDate, startDate, endDate, recurrence, deadlineAt,
          status: "open", createdAt: serverTimestamp(), createdBy: state.user.uid,
          selectedDates: [], selectionLog: [], completedUids: [],
          dateVotingExpiresAt: dateVotingExpirationMap(startDate, endDate),
          unlockedPastDates: []
        });
        $("#round-dialog").close();
        selectRound(roundId);
      } catch (error) {
        console.error("No se pudo crear el periodo.", error);
        $("#round-error").textContent = friendlyErrorMessage(error, "No se pudo crear el periodo. Comprueba tu conexión y vuelve a intentarlo.");
      }
    }

    function settingsSignature(calendar) {
      if (!calendar) return "";
      return JSON.stringify([
        calendar.previousDays || 0,
        calendar.nextDays || 0,
        Array.isArray(calendar.extraDates) ? calendar.extraDates : []
      ]);
    }

    function subscribeMonthData() {
      state.monthUnsubscribe.forEach(unsubscribe => unsubscribe());
      state.monthUnsubscribe = [];
      state.availability = [];
      state.participation = [];
      state.reopenRequests = [];
      state.selectionHistory = [];
      state.provisionalAvailability = [];
      state.dayNotes = [];
      if (!state.calendar || !state.selectedCalendarId) return;
      const calendarId = state.selectedCalendarId;
      if (!state.round) return;
      const availabilityRef = query(
        collection(db, "calendars", calendarId, "availability"),
        where("roundId", "==", state.round.roundId)
      );
      state.monthUnsubscribe.push(onSnapshot(availabilityRef, snapshot => {
        state.availability = snapshot.docs.map(recordDoc => ({ id: recordDoc.id, ...recordDoc.data() }));
        scheduleCalendarDraw();
        if ($("#availability-dialog").open) renderDayNotes(state.selectedDate);
        setSync("En tiempo real", "ok");
      }, error => {
        console.error(`subscribeMonthData: falló calendars/${calendarId}/availability onSnapshot.`, error);
        showError(firestoreErrorText(`subscribeMonthData (availability de ${state.round.roundId})`, error));
        setSync("Error de sincronización", "error");
      }));

      state.monthUnsubscribe.push(onSnapshot(query(
        collection(db, "calendars", calendarId, "participation"),
        where("roundId", "==", state.round.roundId)
      ), snapshot => {
        state.participation = snapshot.docs.map(recordDoc => ({ id: recordDoc.id, ...recordDoc.data() }));
        scheduleCalendarDraw();
        closeExpiredRound();
      }, error => {
        console.error(`subscribeMonthData: falló calendars/${calendarId}/participation onSnapshot.`, error);
        showError(firestoreErrorText(`subscribeMonthData (participation de ${state.round.roundId})`, error));
      }));
      state.monthUnsubscribe.push(onSnapshot(query(
        collection(db, "calendars", calendarId, "roundRequests"),
        where("roundId", "==", state.round.roundId)
      ), snapshot => {
        state.reopenRequests = snapshot.docs.map(requestDoc => ({ id: requestDoc.id, ...requestDoc.data() }));
        renderRoundStatus();
        if (canManage() && $("#manage-dialog").open) renderManagementLists();
      }, error => {
        console.error(`subscribeMonthData: falló calendars/${calendarId}/roundRequests onSnapshot.`, error);
        showError(firestoreErrorText(`subscribeMonthData (roundRequests de ${state.round.roundId})`, error));
      }));
      state.monthUnsubscribe.push(onSnapshot(query(
        collection(db, "calendars", calendarId, "selectionHistory"),
        where("roundId", "==", state.round.roundId),
        orderBy("changedAt", "desc"),
        limit(100)
      ), snapshot => {
        state.selectionHistory = snapshot.docs.map(entry => ({ id: entry.id, ...entry.data() })).sort((a, b) =>
          (a.changedAt?.toMillis?.() || 0) - (b.changedAt?.toMillis?.() || 0)
        );
        renderFinalSelection();
      }, error => {
        console.error(`subscribeMonthData: falló calendars/${calendarId}/selectionHistory onSnapshot.`, error);
        showError(firestoreErrorText(`subscribeMonthData (selectionHistory de ${state.round.roundId})`, error));
      }));
      state.monthUnsubscribe.push(onSnapshot(query(
        collection(db, "calendars", calendarId, "provisionalAvailability"),
        where("roundId", "==", state.round.roundId),
        where("playerId", "==", state.user.uid)
      ), snapshot => {
        state.provisionalAvailability = snapshot.docs.map(recordDoc => ({ id: recordDoc.id, ...recordDoc.data() }));
        scheduleCalendarDraw();
      }, error => {
        console.error(`subscribeMonthData: falló calendars/${calendarId}/provisionalAvailability onSnapshot.`, error);
        showError(firestoreErrorText(`subscribeMonthData (provisionalAvailability de ${state.round.roundId})`, error));
      }));
      state.monthUnsubscribe.push(onSnapshot(query(
        collection(db, "calendars", calendarId, "dayNotes"),
        where("roundId", "==", state.round.roundId)
      ), snapshot => {
        state.dayNotes = snapshot.docs.map(recordDoc => ({ id: recordDoc.id, ...recordDoc.data() }));
        if ($("#availability-dialog").open) renderDayNotes(state.selectedDate);
      }, error => {
        console.error(`subscribeMonthData: falló calendars/${calendarId}/dayNotes onSnapshot.`, error);
        showError(firestoreErrorText(`subscribeMonthData (dayNotes de ${state.round.roundId})`, error));
      }));
    }

    async function openCalendar(calendarId, { preserveError = false } = {}) {
      if (!preserveError) clearError();
      if (!state.user?.uid) throw new Error("No hay una sesión autenticada.");
      const membershipSnapshot = await getDoc(doc(db, "calendars", calendarId, "members", state.user.uid));
      let memberRole = membershipSnapshot.exists() ? membershipSnapshot.data().role : "";
      if (!membershipSnapshot.exists()) {
        const ownerCalendarSnapshot = await getDoc(doc(db, "calendars", calendarId));
        if (!ownerCalendarSnapshot.exists() || ownerCalendarSnapshot.data().ownerUid !== state.user.uid) {
          throw new Error(`openCalendar: no existe la membresía de ${state.user.uid} en ${calendarId}.`);
        }
        memberRole = "owner";
      }
      if (!memberRole) {
        throw new Error(`openCalendar: no existe la membresía de ${state.user.uid} en ${calendarId}.`);
      }
      const member = state.calendars.find(calendar => calendar.id === calendarId);
      if (!member) {
        const calendarSnapshot = await getDoc(doc(db, "calendars", calendarId));
        if (!calendarSnapshot.exists()) throw new Error(`openCalendar: no existe el calendario ${calendarId}.`);
        const discoveredCalendar = {
          id: calendarId, ...calendarSnapshot.data(), role: memberRole
        };
        state.calendars.push(discoveredCalendar);
      }
      unsubscribeCalendar();
      state.selectedCalendarId = calendarId;
      const selectedCalendar = state.calendars.find(calendar => calendar.id === calendarId);
      state.role = memberRole;
      state.calendar = { ...selectedCalendar, role: state.role };
      state.extraDates = Array.isArray(selectedCalendar.extraDates) ? selectedCalendar.extraDates : [];
      state.members = [];
      state.availability = [];
      state.participation = [];
      state.rounds = [];
      state.round = null;
      state.reopenRequests = [];
      state.selectionHistory = [];
      state.provisionalAvailability = [];
      $("#dashboard").classList.add("hidden");
      $("#calendar-view").classList.remove("hidden");
      $("#month-title").textContent = monthFormatter.format(utcMonthStart());
      setSync("Conectando…", "busy");
      listenToCalendar();
    }

    function extraDateSet() {
      const neighborMonths = neighborMonthIds();
      const dates = new Set(state.extraDates.filter(value => neighborMonths.has(value.slice(0, 7))));
      const month = utcMonthStart();
      const previousDays = Number(state.calendar.previousDays || 0);
      const nextDays = Number(state.calendar.nextDays || 0);
      for (let offset = 1; offset <= previousDays; offset += 1) {
        dates.add(dateKey(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1 - offset))));
      }
      for (let offset = 0; offset < nextDays; offset += 1) {
        dates.add(dateKey(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1 + offset))));
      }
      return dates;
    }

    function drawCalendar() {
      if (!state.calendar || !state.round) {
        $("#winner-banner").classList.add("hidden");
        $("#calendar-grid").innerHTML = "";
        $("#month-title").textContent = eventLabel(state.calendar || {});
        return;
      }
      const roundClosed = state.round.status === "closed";
      if (roundClosed && $("#availability-dialog").open) $("#availability-dialog").close();
      const finalDates = displayedFinalDates(state.round);
      const winnerDates = new Set(
        roundClosed && Array.isArray(finalDates) ? finalDates : []
      );
      renderWinnerBanner(winnerDates);
      const today = dateKey(new Date());
      const first = firstDateToDisplay();
      const last = lastDateToDisplay();
      const extraDates = extraDateSet();
      const selectedDates = [];
      for (let date = first; date <= last; date = new Date(date.getTime() + 86400000)) {
        selectedDates.push(dateKey(date));
      }
      if (selectedDates.length > 366) {
        showError("Este periodo supera el límite de 366 días. Divídelo en varios periodos.");
        return;
      }
      $("#month-title").textContent = dateRange(state.round.startDate, state.round.endDate);
      const cells = [];
      const firstOffset = (first.getUTCDay() + 6) % 7;
      for (let i = 0; i < firstOffset; i += 1) cells.push('<span class="day-cell-empty" aria-hidden="true"></span>');

      selectedDates.forEach(key => {
        const date = parseDate(key);
        const isWinner = winnerDates.has(key);
        const records = state.availability.filter(record =>
          record.date === key && record.roundId === state.round.roundId &&
          record.status !== "none" && availabilityIsVisible(record)
        );
        const pendingRequest = activeOwnLateRequest();
        const provisional = state.provisionalAvailability.filter(record =>
          record.date === key && record.playerId === state.user.uid &&
          pendingRequest && record.requestId === pendingRequest.id
        );
        const ownProvisional = provisional[0];
        if (ownProvisional?.status && ownProvisional.status !== "none") {
          records.push({ ...ownProvisional, provisional: true });
        }
        const ownRecord = ownProvisional
          ? ownProvisional.status === "none" ? null : ownProvisional
          : records.find(record => record.playerId === state.user.uid);
        const ownStatus = ownRecord ? ({ yes: "SÍ", cond: "COND", no: "NO" }[ownRecord.status] || "—") : "—";
        const ownClass = ownRecord ? ownRecord.status : "empty";
        const markedStatuses = new Set(records.map(record => record.status));
        const statusClass = records.length === 0
          ? "status-empty"
          : markedStatuses.size > 1
            ? "status-mixed"
            : `status-${records[0].status}`;
        const statusColors = { yes: "rgb(22 101 52 / 32%)", cond: "rgb(146 64 14 / 31%)", no: "rgb(159 18 57 / 30%)" };
        const mixedStops = [...markedStatuses].sort((a, b) => ["yes", "cond", "no"].indexOf(a) - ["yes", "cond", "no"].indexOf(b))
          .map((status, index, statuses) =>
            `${statusColors[status]} ${index * 100 / statuses.length}% ${(index + 1) * 100 / statuses.length}%`
          ).join(", ");
        const mixedStyle = markedStatuses.size > 1
          ? ` style="--mixed-background: linear-gradient(135deg, ${mixedStops});"`
          : "";
        const marks = records.map(record => {
          const icon = record.status === "yes" ? "✓" : record.status === "cond" ? "?" : record.status === "no" ? "✕" : "";
          if (!icon) return "";
          const participation = state.participation.find(item => item.playerId === record.playerId);
          const late = isLate(participation) || isRecordLate(record);
          const note = record.status === "cond" && record.note ? ` · ${record.note}` : "";
          const name = playerName(record.playerId) || record.playerName || "Participante";
          return `<div class="mark ${record.status}${late ? " tardy" : ""}${record.provisional ? " provisional" : ""}" title="${escapeHtml(name + note)}"><span class="mark-icon">${icon}</span>${escapeHtml(name)}${escapeHtml(note)}${late ? ' <span class="tardy-tag">TARDÍO</span>' : ""}${record.provisional ? ' <span class="tardy-tag">PENDIENTE</span>' : ""}</div>`;
        }).join("");
        const classes = [
          "day-cell",
          statusClass,
          isWinner ? "winner" : "",
          !isVoteDateAllowed(key) ? "vote-locked" : "",
          date.getUTCDay() === 0 || date.getUTCDay() === 6 ? "weekend" : "",
          key === today ? "today" : "",
          extraDates.has(key) ? "extra" : ""
        ].filter(Boolean).join(" ");
        const winnerBadge = isWinner
          ? `<span class="winner-badge">${state.round.acceptedProposalId
            ? winnerDates.size > 1 ? "FECHAS APROBADAS" : "APROBADA"
            : winnerDates.size > 1 ? "EMPATE" : "GANADOR"}</span>`
          : "";
        const lockMessage = voteDateLockMessage(key);
        const lockBadge = lockMessage
          ? `<span class="date-lock-badge">${key < today ? "DÍA PASADO" : "VOTACIÓN BLOQUEADA"}</span>`
          : "";
        const winnerAccessibleLabel = isWinner
          ? winnerDates.size > 1 ? ", día ganador en empate" : ", día ganador"
          : "";
        cells.push(`<button type="button" class="${classes}"${mixedStyle} data-date="${key}" aria-label="${escapeHtml(fullDateFormatter.format(date) + winnerAccessibleLabel + (lockMessage ? `, ${lockMessage}` : ""))}, tu estado: ${ownStatus}">
          <span class="day-top"><span class="day-number">${date.getUTCDate()}</span><span class="own-status ${ownClass}">${ownStatus}</span></span>
          ${winnerBadge}
          ${lockBadge}
          <span class="marks">${marks}</span></button>`);
      });
      for (let i = 0; i < (7 - cells.length % 7) % 7; i += 1) cells.push('<span class="day-cell-empty" aria-hidden="true"></span>');
      $("#calendar-grid").innerHTML = cells.join("");
      if (roundClosed) {
        $("#calendar-grid").querySelectorAll("[data-date]").forEach(button => {
          button.disabled = true;
          button.removeAttribute("data-date");
          button.classList.add("closed");
          button.setAttribute("aria-disabled", "true");
          button.setAttribute("aria-label", `${button.getAttribute("aria-label")}, periodo cerrado, solo lectura`);
          button.title = "Periodo cerrado: los dias son de solo lectura.";
        });
      } else {
        $("#calendar-grid").querySelectorAll("[data-date]").forEach(button => button.addEventListener("click", () => openAvailability(button.dataset.date)));
      }
      renderParticipation();
      renderRanking();
      renderDeadline();
      renderRoundStatus();
      renderFinalSelection();
    }

    function renderWinnerBanner(winnerDates) {
      const banner = $("#winner-banner");
      banner.classList.toggle("hidden", winnerDates.size === 0);
      if (!winnerDates.size) return;
      const formattedDates = [...winnerDates]
        .map(date => fullDateFormatter.format(parseDate(date)));
      const datesText = formattedDates.length === 1
        ? formattedDates[0]
        : `${formattedDates.slice(0, -1).join(", ")} y ${formattedDates[formattedDates.length - 1]}`;
      $("#winner-banner-title").textContent = state.round.acceptedProposalId
        ? "PROPUESTA DEL MODERADOR APROBADA"
        : winnerDates.size === 1 ? "DÍA GANADOR" : "DÍAS GANADORES · EMPATE";
      $("#winner-banner-dates").textContent = datesText;
    }

    function isLate(participation) {
      if (!participation?.submittedAt?.toDate) return false;
      const deadline = state.round?.deadlineAt?.toDate?.();
      return Boolean(deadline && participation.submittedAt.toDate().getTime() > deadline.getTime());
    }

    function isRecordLate(record) {
      const deadline = state.round?.deadlineAt?.toDate?.();
      return Boolean(deadline && record.updatedAt?.toDate && record.updatedAt.toDate().getTime() > deadline.getTime());
    }

    function renderDeadline() {
      if (!state.round) return;
      const deadline = state.round.deadlineAt?.toDate?.();
      const closedAt = state.round.closedAt?.toDate?.();
      const locked = !canEditAvailability();
      const utcFormatter = new Intl.DateTimeFormat("es-ES", {
        dateStyle: "medium", timeStyle: "short", timeZone: "UTC"
      });
      const localFormatter = new Intl.DateTimeFormat("es-ES", {
        weekday: "short", day: "numeric", month: "short", year: "numeric",
        hour: "2-digit", minute: "2-digit", timeZoneName: "short"
      });
      $("#deadline-banner").classList.toggle("late", locked);
      $("#deadline-banner").textContent = deadline
        ? `Plazo · UTC: ${utcFormatter.format(deadline)} · Tu hora local: ${localFormatter.format(deadline)}.${closedAt ? ` Cierre efectivo · UTC: ${utcFormatter.format(closedAt)} · hora local: ${localFormatter.format(closedAt)}.` : ""} ${locked ? "Periodo cerrado; para responder tarde solicita una reapertura." : "Puedes modificar tus marcas hasta el cierre; después hay 24 horas de gracia."}`
        : "El moderador aún no ha definido el cierre de este periodo.";
      if (state.round.status === "closed") {
        $("#deadline-banner").textContent += " Los dias son de solo lectura; los mensajes y documentos siguen disponibles.";
      }
    }

    function renderParticipation() {
      if (!state.members.length || !state.round) return;
      const hasLateMark = uid => state.availability.some(record =>
        record.playerId === uid && availabilityIsVisible(record) && isRecordLate(record)
      );
      const done = state.members.filter(member =>
        state.participation.some(item => item.playerId === member.uid && item.completed === true) &&
        !isLate(state.participation.find(item => item.playerId === member.uid)) && !hasLateMark(member.uid)
      );
      const graceEnd = state.round.reopenUntil?.toDate?.()
        || (state.round.deadlineAt?.toDate ? new Date(state.round.deadlineAt.toDate().getTime() + 86400000) : null);
      const missingIsLate = state.round.status === "closed" || (graceEnd && Date.now() >= graceEnd.getTime());
      const late = state.members.filter(member => {
        const participation = state.participation.find(item => item.playerId === member.uid);
        return participation?.completed === true ? isLate(participation) || hasLateMark(member.uid) : missingIsLate;
      });
      const missing = state.members.filter(member =>
        !late.includes(member) && !state.participation.some(item => item.playerId === member.uid && item.completed === true)
      );
      const names = members => members.length ? members.map(member => escapeHtml(member.name || member.email)).join(", ") : "Nadie";
      $("#participation-list").innerHTML = `
        <div class="people-group done"><strong>Completaron a tiempo (${done.length})</strong>${names(done)}</div>
        <div class="people-group late"><strong>Tardíos (${late.length})</strong>${names(late)}</div>
        <div class="people-group missing"><strong>Faltan (${missing.length})</strong>${names(missing)}</div>`;
    }

    function renderRanking() {
      if (!state.round) {
        $("#ranking-list").innerHTML = "";
        return [];
      }
      const ranked = [];
      for (let date = parseDate(state.round.startDate); date <= parseDate(state.round.endDate); date.setUTCDate(date.getUTCDate() + 1)) {
        const records = state.availability.filter(record =>
          record.date === dateKey(date) && record.roundId === state.round.roundId &&
          record.status !== "none" && availabilityIsVisible(record)
        );
        const yes = records.filter(record => record.status === "yes");
        const cond = records.filter(record => record.status === "cond");
        const no = records.filter(record => record.status === "no");
        ranked.push({ date: new Date(date), records, yes, cond, no, score: yes.length * 2 + cond.length - no.length * 3 });
      }
      ranked.sort((a, b) => b.score - a.score || a.date - b.date);
      const markedDays = ranked.filter(day => day.records.length > 0);
      $("#ranking-list").innerHTML = markedDays.length ? markedDays.map(day => {
        const dateValue = dateKey(day.date);
        const selected = isFinalSelectionDate(state.round, dateValue);
        const recommended = state.round.status === "closed" &&
          !state.round.acceptedProposalId &&
          !selected && (state.round.candidateDates || []).includes(dateValue);
        const list = records => records.length ? records.map(record => {
          const note = record.status === "cond" && record.note ? ` (${escapeHtml(record.note)})` : "";
          const late = isLate(state.participation.find(item => item.playerId === record.playerId)) || isRecordLate(record);
          return `${escapeHtml(playerName(record.playerId) || record.playerName || "Participante")}${note}${late ? ' <span class="tardy-tag">TARDÍO</span>' : ""}`;
        }).join(", ") : "—";
        const weekend = day.date.getUTCDay() === 0 || day.date.getUTCDay() === 6;
        const selectionLabel = selected
          ? state.round.selectionFinalizedBy === "automatic" ? " · DÍA FINAL" : " · PROPUESTA FINAL"
          : recommended ? " · MÁS VALORADO" : "";
        return `<article class="rank-item${selected ? " selected" : recommended ? " recommended" : ""}${weekend ? " weekend" : ""}"><div class="rank-top"><span class="rank-date">${escapeHtml(shortDateFormatter.format(day.date))}${weekend ? " · FIN DE SEMANA" : ""}${selectionLabel}</span><span class="rank-score">${day.score > 0 ? "+" : ""}${day.score} pts</span></div>
          <div class="rank-group yes"><strong>SÍ</strong>${list(day.yes)}</div>
          <div class="rank-group cond"><strong>CONDICIONES</strong>${list(day.cond)}</div>
          <div class="rank-group no"><strong>NO</strong>${list(day.no)}</div></article>`;
      }).join("") : '<p class="empty">Todavía no hay días marcados por el grupo.</p>';
      return ranked;
    }

    function activeOwnLateRequest() {
      return state.reopenRequests.find(request =>
        request.uid === state.user?.uid && request.status === "pending" && request.requestedAt?.toDate &&
        Date.now() - request.requestedAt.toDate().getTime() < 24 * 60 * 60 * 1000
      ) || null;
    }

    function reopenedMemberUids(round) {
      if (Array.isArray(round?.reopenedForUids)) return round.reopenedForUids;
      return round?.reopenedForUid ? [round.reopenedForUid] : [];
    }

    function canRespondDuringReopen(round, uid = state.user?.uid) {
      return round?.reopenScope !== "requester" || reopenedMemberUids(round).includes(uid);
    }

    function canRequestLateAccess(round = state.round) {
      if (!round || canManage()) return false;
      if (round.status === "closed") return true;
      const reopenUntil = round.reopenUntil?.toDate?.().getTime();
      return round.status === "open"
        && round.reopenScope === "requester"
        && Number.isFinite(reopenUntil)
        && Date.now() < reopenUntil
        && !canRespondDuringReopen(round);
    }

    function needsProvisionalLateMarks(request = activeOwnLateRequest()) {
      return Boolean(request && (
        state.round?.status === "closed"
        || (
          state.round?.status === "open"
          && state.round.reopenScope === "requester"
          && !canRespondDuringReopen(state.round)
        )
      ));
    }

    function canEditAvailability() {
      if (!state.round) return false;
      const now = Date.now();
      const deadline = state.round.deadlineAt?.toDate?.().getTime();
      if (state.round.status === "closed") return false;
      if (state.round.reopenUntil?.toDate) {
        if (now >= state.round.reopenUntil.toDate().getTime()) return false;
        if (!canRespondDuringReopen(state.round)) return Boolean(activeOwnLateRequest());
        return true;
      }
      if (Number.isFinite(deadline) && now <= deadline + 24 * 60 * 60 * 1000) return true;
      return false;
    }

    function availabilityIsVisible(record) {
      if (!record.reopenRequestId) return true;
      const request = state.reopenRequests.find(item => item.id === record.reopenRequestId);
      return request?.status === "approved";
    }

    function pendingReopenRequests(round = state.round) {
      return state.reopenRequests.filter(request => {
        const requestedAt = request.requestedAt?.toDate?.().getTime();
        return request.status === "pending"
          && request.roundId === round?.roundId
          && Number.isFinite(requestedAt)
          && Date.now() < requestedAt + 86400000;
      });
    }

    function renderManagerReopenOptions() {
      const scopeSelect = $("#manager-reopen-scope");
      const requesterField = $("#manager-reopen-requester-field");
      const requesterSelect = $("#manager-reopen-requester");
      const previousSelection = requesterSelect.value;
      const requests = pendingReopenRequests();
      requesterSelect.innerHTML = requests.length
        ? requests.map(request => `<option value="${escapeHtml(request.id)}">${escapeHtml(request.name || request.email)}</option>`).join("")
        : '<option value="">No hay solicitudes pendientes</option>';
      if (requests.some(request => request.id === previousSelection)) {
        requesterSelect.value = previousSelection;
      }
      const requesterOption = scopeSelect.querySelector('option[value="requester"]');
      requesterOption.disabled = requests.length === 0;
      if (scopeSelect.value === "requester" && requests.length === 0) {
        scopeSelect.value = "all";
      }
      requesterField.classList.toggle("hidden", scopeSelect.value !== "requester");
      requesterSelect.disabled = requests.length === 0;
    }

    function renderRoundStatus() {
      const round = state.round;
      if (!round) {
        $("#round-controls").classList.add("hidden");
        return;
      }
      const own = state.participation.find(item => item.playerId === state.user?.uid);
      const locked = !canEditAvailability();
      const ownRequest = activeOwnLateRequest();
      const lastOwnRequest = state.reopenRequests.find(item => item.uid === state.user?.uid);
      $("#round-controls").classList.remove("hidden");
      const requesterReopen = round.status === "open" && round.reopenScope === "requester"
        && canRespondDuringReopen(round);
      $("#finish-round").classList.toggle("hidden", locked || (own?.completed === true && !requesterReopen) || Boolean(ownRequest));
      $("#finish-round").textContent = "He terminado de indicar disponibilidad";
      $("#close-round").classList.toggle("hidden", !canManage() || round.status === "closed");
      $("#manager-reopen-controls").classList.toggle("hidden", !canManage() || round.status !== "closed");
      if (canManage() && round.status === "closed") renderManagerReopenOptions();
      $("#request-reopen").classList.toggle("hidden", !canRequestLateAccess(round) || Boolean(ownRequest));
      $("#request-reopen").textContent = "Solicitar participar / votar tarde";
      const requests = state.reopenRequests.filter(item => item.status === "pending");
      const graceEnds = round.deadlineAt?.toDate ? new Date(round.deadlineAt.toDate().getTime() + 86400000) : null;
      const requesterOnly = round.reopenScope === "requester";
      const deadlineText = round.deadlineAt?.toDate
        ? `Cierre configurado: ${new Intl.DateTimeFormat("es-ES", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(round.deadlineAt.toDate())} UTC.`
        : "Sin fecha de cierre configurada.";
      $("#round-status").textContent = [
        `Estado: ${round.status === "closed" ? "cerrada" : "abierta"}.`,
        deadlineText,
        (round.reopenUntil?.toDate ? round.reopenUntil.toDate() : graceEnds)
          ? `La ventana de respuesta termina: ${new Intl.DateTimeFormat("es-ES", { dateStyle: "short", timeStyle: "short", timeZone: "UTC" }).format(round.reopenUntil?.toDate ? round.reopenUntil.toDate() : graceEnds)} UTC.`
          : "",
        round.reopenUntil?.toDate
          ? requesterOnly
            ? `La reapertura es solo para ${playerName(round.reopenedForUid) || "quien la solicitó"}.`
            : "La reapertura está disponible para todos los participantes."
          : "",
        locked && requesterOnly && round.reopenUntil?.toDate
          ? "No puedes modificar la disponibilidad durante esta reapertura."
          : "",
        ownRequest ? "Tu solicitud tardía está pendiente de revisión." : "",
        !ownRequest && lastOwnRequest?.status === "rejected" ? "El moderador rechazó la solicitud; el periodo sigue cerrado." : "",
        !ownRequest && lastOwnRequest?.status === "expired" ? "La solicitud expiró sin aprobación; el periodo sigue cerrado." : "",
        canManage() && requests.length ? `Solicitudes de reapertura pendientes: ${requests.length}.` : ""
      ].filter(Boolean).join(" ");
      $("#request-reopen").textContent = ownRequest ? "Solicitud tardía enviada" : "Solicitar participar / votar tarde";
      $("#request-reopen").disabled = Boolean(ownRequest);
    }

    async function completeRound() {
      if (!canEditAvailability()) return;
      if (activeOwnLateRequest()) {
        $("#round-status").textContent = "Tus marcas tardías son provisionales mientras el moderador revisa la reapertura.";
        return;
      }
      const roundId = state.round.roundId;
      const roundRef = doc(db, "calendars", state.selectedCalendarId, "rounds", roundId);
      const participationRef = doc(db, "calendars", state.selectedCalendarId, "participation", `${roundId}__${state.user.uid}`);
      try {
        await runTransaction(db, async transaction => {
          const [roundSnapshot, participationSnapshot] = await Promise.all([
            transaction.get(roundRef), transaction.get(participationRef)
          ]);
          if (!roundSnapshot.exists()) throw new Error("El periodo ya no existe.");
          const currentRound = roundSnapshot.data();
          const existing = participationSnapshot.exists() ? participationSnapshot.data() : null;
          const currentMemberIds = new Set(state.members.map(member => member.uid));
          const completedUids = new Set((currentRound.completedUids || []).filter(uid => currentMemberIds.has(uid)));
          completedUids.add(state.user.uid);
          const markedDates = [...new Set(state.availability.filter(item =>
            item.playerId === state.user.uid && availabilityIsVisible(item)
          ).map(item => item.date))].sort();
          transaction.set(participationRef, {
            roundId, month: roundId, playerId: state.user.uid, markedDates,
            completed: true, submittedAt: existing?.submittedAt || serverTimestamp()
          });
          if (currentRound.status === "open") {
            const update = { completedUids: [...completedUids] };
            const deadlineAt = currentRound.deadlineAt?.toDate?.().getTime();
            const reopenUntil = currentRound.reopenUntil?.toDate?.().getTime();
            if (deadlineAt <= Date.now() && (!reopenUntil || Date.now() >= reopenUntil) &&
                completedUids.size >= Number(state.calendar.memberCount || state.members.length)) {
              const candidates = calculateCandidateDates();
              Object.assign(update, {
                status: "closed", closedAt: serverTimestamp(), closedBy: state.user.uid,
                candidateDates: candidates, availableDates: allRoundDates(),
                selectedDates: candidates,
                selectionFinalizedAt: candidates.length ? serverTimestamp() : null,
                selectionFinalizedBy: candidates.length ? "automatic" : null
              });
            }
            transaction.update(roundRef, update);
          }
        });
      } catch (error) {
        console.error("No se pudo completar el periodo.", error);
        showError(friendlyErrorMessage(error, "No se pudo guardar que has terminado este periodo. Comprueba tu conexión e inténtalo de nuevo."));
      }
    }

    function calculateCandidateDates() {
      const ranked = renderRanking();
      if (!ranked.length) return [];
      const marked = ranked.filter(day => day.records.length > 0 && isVoteDateAllowed(dateKey(day.date)));
      if (!marked.length || marked[0].score <= 0) return [];
      const configuredCount = Math.max(1, Number(state.calendar?.finalDateCount || 1));
      if (configuredCount === 1) {
        const topScore = marked[0].score;
        return marked.filter(day => day.score === topScore).map(day => dateKey(day.date));
      }
      const topScore = marked[0].score;
      const selected = marked.filter(day => day.score === topScore).slice(0, configuredCount);
      if (selected.length < configuredCount) {
        for (const day of marked) {
          const key = dateKey(day.date);
          if (!selected.some(item => dateKey(item.date) === key)) {
            selected.push(day);
            if (selected.length >= configuredCount) break;
          }
        }
      }
      return selected.map(day => dateKey(day.date));
    }

    function allRoundDates() {
      if (!state.round) return [];
      const dates = [];
      for (let date = parseDate(state.round.startDate); date <= parseDate(state.round.endDate); date.setUTCDate(date.getUTCDate() + 1)) {
        dates.push(dateKey(date));
      }
      return dates;
    }

    async function closeRound() {
      if (!canManage() || !state.round || state.round.status === "closed") return;
      const confirmed = await showActionDialog({
        title: "Cerrar el plazo",
        message: "¿Cerrar ahora el plazo de este periodo? Las personas que falten aparecerán como tardías.",
        confirmLabel: "Cerrar plazo",
        danger: true
      });
      if (!confirmed) return;
      const candidates = calculateCandidateDates();
      try {
        await updateDoc(doc(db, "calendars", state.selectedCalendarId, "rounds", state.round.roundId), {
          status: "closed", closedAt: serverTimestamp(), closedBy: state.user.uid,
          candidateDates: candidates, availableDates: allRoundDates(),
          selectedDates: candidates,
          selectionFinalizedAt: candidates.length ? serverTimestamp() : null,
          selectionFinalizedBy: candidates.length ? "automatic" : null
        });
      } catch (error) {
        console.error("No se pudo cerrar el plazo.", error);
        showError(friendlyErrorMessage(error, "No se pudo cerrar el plazo. Comprueba que tienes permisos de moderación y vuelve a intentarlo."));
      }
    }

    async function clearRoundVotes(roundId) {
      const votes = await getDocs(collection(db, "calendars", state.selectedCalendarId, "votes"));
      const roundVotes = votes.docs.filter(vote => vote.data().roundId === roundId);
      for (let offset = 0; offset < roundVotes.length; offset += 450) {
        const batch = writeBatch(db);
        roundVotes.slice(offset, offset + 450).forEach(vote => batch.delete(vote.ref));
        await batch.commit();
      }
    }

    async function reopenRoundDirectly() {
      if (!canManage() || !state.round || state.round.status !== "closed") return;
      const durationHours = Number($("#manager-reopen-duration").value);
      if (!Number.isInteger(durationHours) || durationHours < 1 || durationHours > 168) {
        $("#round-status").textContent = "Indica una duración entera de entre 1 y 168 horas.";
        return;
      }
      const scope = $("#manager-reopen-scope").value;
      if (scope === "requester") {
        const request = pendingReopenRequests().find(item => item.id === $("#manager-reopen-requester").value);
        if (!request) {
          $("#round-status").textContent = "Selecciona una solicitud pendiente y vigente.";
          return;
        }
        const confirmedRequester = request.name || request.email;
        const confirmed = await showActionDialog({
          title: "Reabrir para un participante",
          message: `¿Quieres reabrir este periodo para ${confirmedRequester} durante ${durationHours} ${durationHours === 1 ? "hora" : "horas"}? Se cerrará automáticamente cuando termine.`,
          confirmLabel: "Sí, reabrir periodo"
        });
        if (!confirmed) return;
        await reviewReopenRequest(request, true, { scope, durationHours });
        return;
      }
      const confirmed = await showActionDialog({
        title: "Reabrir periodo",
        message: `¿Quieres reabrir este periodo para todos los participantes durante ${durationHours} ${durationHours === 1 ? "hora" : "horas"}?`,
        confirmLabel: "Sí, reabrir periodo"
      });
      if (!confirmed) return;
      const roundId = state.round.roundId;
      try {
        await clearRoundVotes(roundId);
        await updateDoc(doc(db, "calendars", state.selectedCalendarId, "rounds", roundId), {
          status: "open",
          reopenUntil: new Date(Date.now() + durationHours * 60 * 60 * 1000),
          reopenScope: "all",
          reopenedForUid: state.user.uid,
          reopenedForUids: [state.user.uid],
          reopenedBy: state.user.uid,
          reopenedAt: serverTimestamp(),
          resultsSentAt: null,
          selectionNoticeSentAt: null,
          selectionFinalizedAt: null
        });
        showNotice(`Periodo reabierto para todos durante ${durationHours} ${durationHours === 1 ? "hora" : "horas"}.`, true);
      } catch (error) {
        console.error("No se pudo reabrir el periodo directamente.", error);
        showError(friendlyErrorMessage(error, "No se pudo reabrir el periodo. Comprueba que tienes permisos de moderación y vuelve a intentarlo."));
      }
    }

    async function closeExpiredRound() {
      if (!state.round || state.round.status === "closed") return;
      const deadline = state.round.deadlineAt?.toDate?.();
      if (!deadline) return;
      const allComplete = state.members.length > 0 && state.members.every(member =>
        state.participation.some(item => item.playerId === member.uid && item.completed === true)
      );
      const reopenUntil = state.round.reopenUntil?.toDate?.();
      const graceEnd = reopenUntil || new Date(deadline.getTime() + 86400000);
      const reopenedUids = reopenedMemberUids(state.round);
      const requesterReopenComplete = state.round.reopenScope === "requester"
        && reopenedUids.length > 0
        && reopenedUids.every(uid => state.participation.some(item => item.playerId === uid && item.completed === true));
      if (!requesterReopenComplete && (reopenUntil
        ? Date.now() < graceEnd.getTime()
        : Date.now() < deadline.getTime() || (!allComplete && Date.now() < graceEnd.getTime()))) return;
      try {
        const candidates = calculateCandidateDates();
        await updateDoc(doc(db, "calendars", state.selectedCalendarId, "rounds", state.round.roundId), {
          status: "closed", closedAt: serverTimestamp(), closedBy: "automatic",
          candidateDates: candidates, availableDates: allRoundDates(),
          selectedDates: candidates,
          selectionFinalizedAt: candidates.length ? serverTimestamp() : null,
          selectionFinalizedBy: candidates.length ? "automatic" : null
        });
      } catch (error) {
        console.error("No se pudo cerrar automáticamente el periodo.", error);
        showError(friendlyErrorMessage(error, "No se pudo cerrar el plazo automáticamente. Se volverá a intentar más tarde."));
      }
    }

    async function requestReopen() {
      if (!canRequestLateAccess()) return;
      const requestRef = doc(db, "calendars", state.selectedCalendarId, "roundRequests", `${state.round.roundId}__${state.user.uid}`);
      try {
        const existing = await getDoc(requestRef);
        if (existing.exists()) {
          await updateDoc(requestRef, {
            status: "pending", requestedAt: serverTimestamp(),
            notificationSentAt: null, decisionNoticeSentAt: null
          });
        } else {
          await setDoc(requestRef, {
            roundId: state.round.roundId, uid: state.user.uid,
            name: state.user.displayName || state.user.email,
            email: state.user.email.trim().toLowerCase(), status: "pending", requestedAt: serverTimestamp()
          });
        }
        $("#round-status").textContent = "Solicitud para participar o votar tarde enviada. Puedes guardar tus marcas provisionalmente mientras espera aprobación.";
      } catch (error) {
        console.error("No se pudo solicitar la reapertura.", error);
        showError(friendlyErrorMessage(error, "No se pudo enviar la solicitud. Comprueba tu conexión y vuelve a intentarlo."));
      }
    }

    async function reviewReopenRequest(request, approve, options = {}) {
      if (!canManage()) return;
      $("#manage-error").textContent = "";
      const requestedAt = request.requestedAt?.toDate?.().getTime();
      if (approve && (!Number.isFinite(requestedAt) || Date.now() >= requestedAt + 86400000)) {
        showError("La solicitud ha superado las 24 horas y ya no se puede aprobar.");
        return;
      }
      const durationHours = Number(options.durationHours);
      if (approve && (!Number.isInteger(durationHours) || durationHours < 1 || durationHours > 168)) {
        $("#manage-error").textContent = "Indica una duración entera de entre 1 y 168 horas.";
        return;
      }
      const reopenScope = options.scope;
      if (approve && !["requester", "all"].includes(reopenScope)) {
        $("#manage-error").textContent = "Elige si la reapertura será solo para quien la solicitó o para todos.";
        return;
      }
      let decisionCommitted = false;
      try {
        const roundRef = doc(db, "calendars", state.selectedCalendarId, "rounds", request.roundId);
        const roundSnapshot = await getDoc(roundRef);
        if (!roundSnapshot.exists()) throw new Error("El periodo de la solicitud ya no existe.");
        const currentRound = roundSnapshot.data();
        if (approve && currentRound.status === "open") {
          const currentReopenUntil = currentRound.reopenUntil?.toDate?.().getTime();
          if (!Number.isFinite(currentReopenUntil) || Date.now() >= currentReopenUntil) {
            throw new Error("La ventana de reapertura actual ya terminó. Espera a que se cierre para revisar esta solicitud.");
          }
        }
        if (approve) {
          await clearRoundVotes(request.roundId);
        }
        const batch = writeBatch(db);
        const requestRef = doc(db, "calendars", state.selectedCalendarId, "roundRequests", request.id);
        batch.update(requestRef, { status: approve ? "approved" : "rejected", reviewedAt: serverTimestamp(), reviewedBy: state.user.uid });
        const provisionalSnapshot = await getDocs(query(
          collection(db, "calendars", state.selectedCalendarId, "provisionalAvailability"),
          where("roundId", "==", request.roundId)
        ));
        const provisional = provisionalSnapshot.docs.filter(record =>
          record.data().playerId === request.uid && record.data().requestId === request.id
        );
        if (approve) {
          const availabilitySnapshot = await getDocs(query(
            collection(db, "calendars", state.selectedCalendarId, "availability"),
            where("roundId", "==", request.roundId)
          ));
          const existingAvailabilityIds = new Set(availabilitySnapshot.docs.map(record => record.id));
          const currentRequestAt = request.requestedAt?.toMillis?.() || 0;
          const acceptedRecords = provisional.filter(record =>
            (record.data().requestAt?.toMillis?.() || 0) === currentRequestAt
          );
          const existingParticipation = state.participation.find(item => item.playerId === request.uid);
          const markedDates = new Set(existingParticipation?.markedDates || []);
          acceptedRecords.forEach(record => {
            const data = record.data();
            const availabilityRef = doc(
              db, "calendars", state.selectedCalendarId, "availability",
              `${request.roundId}__${data.date}__${request.uid}`
            );
            if (data.status === "none") {
              if (existingAvailabilityIds.has(availabilityRef.id)) batch.delete(availabilityRef);
              markedDates.delete(data.date);
            } else {
              batch.set(availabilityRef, {
                roundId: request.roundId, date: data.date, playerId: request.uid,
                playerName: data.playerName, status: data.status, note: data.note,
                updatedAt: serverTimestamp()
              });
              markedDates.add(data.date);
            }
          });
          if (acceptedRecords.length || existingParticipation) {
            batch.set(doc(
              db, "calendars", state.selectedCalendarId, "participation",
              `${request.roundId}__${request.uid}`
            ), {
              roundId: request.roundId, month: request.roundId, playerId: request.uid,
              markedDates: [...markedDates].sort(),
              completed: reopenScope === "requester" ? false : existingParticipation?.completed === true,
              submittedAt: existingParticipation?.submittedAt || null
            });
          }
          const previouslyAuthorized = currentRound.status === "open"
            && currentRound.reopenScope === "requester"
            ? reopenedMemberUids(currentRound)
            : [];
          const reopenedForUids = [...new Set([...previouslyAuthorized, request.uid])];
          batch.update(roundRef, {
            status: "open",
            ...(reopenScope === "requester" ? {
              completedUids: (currentRound.completedUids || []).filter(uid => uid !== request.uid)
            } : {}),
            reopenUntil: new Date(Date.now() + durationHours * 60 * 60 * 1000),
            reopenScope,
            reopenedForUid: request.uid,
            reopenedForUids,
            reopenedBy: state.user.uid, reopenedAt: serverTimestamp(),
            resultsSentAt: null, selectionNoticeSentAt: null, selectionFinalizedAt: null
          });
        }
        await batch.commit();
        decisionCommitted = true;
        for (let offset = 0; offset < provisional.length; offset += 450) {
          const cleanupBatch = writeBatch(db);
          provisional.slice(offset, offset + 450).forEach(record => cleanupBatch.delete(record.ref));
          await cleanupBatch.commit();
        }
        if ($("#manage-dialog").open) $("#manage-dialog").close();
        showNotice(approve
          ? `Solicitud aprobada. La reapertura estará disponible ${reopenScope === "all" ? "para todos" : "solo para quien la solicitó"} durante ${durationHours} ${durationHours === 1 ? "hora" : "horas"}.`
          : "Solicitud de reapertura rechazada.", true);
      } catch (error) {
        console.error("No se pudo revisar la solicitud tardía.", error);
        showError(decisionCommitted
          ? "La solicitud se revisó, pero no se pudieron eliminar todas las respuestas provisionales. El mantenimiento automático lo volverá a intentar."
          : friendlyErrorMessage(error, "No se pudo revisar la solicitud de reapertura. Comprueba los permisos del calendario y vuelve a intentarlo."));
      }
    }

    function renderFinalSelection() {
      const section = $("#final-selection-section");
      if (!state.round || state.round.status !== "closed") {
        section.classList.add("hidden");
        return;
      }
      section.classList.remove("hidden");
      const selectedDates = state.round.selectedDates || [];
      const candidates = state.round.candidateDates || [];
      const finalDates = selectedDates.map(date => fullDateFormatter.format(parseDate(date))).join(", ");
      const candidateDates = candidates.map(date => fullDateFormatter.format(parseDate(date))).join(", ");
      if (selectedDates.length && state.round.selectionFinalizedBy === "automatic") {
        $("#final-selection-summary").textContent = selectedDates.length > 1
          ? `Empate: ${finalDates} obtuvieron la mayor puntuación y quedan como fechas finales recomendadas.`
          : `El día final recomendado por las respuestas del grupo es ${finalDates}.`;
      } else if (selectedDates.length && state.round.acceptedProposalId) {
        $("#final-selection-summary").textContent = `El grupo aprobó la propuesta. La selección final actual es ${finalDates}.`;
      } else if (selectedDates.length && state.round.selectionFinalizedAt) {
        $("#final-selection-summary").textContent = `La fecha final actual es ${finalDates}.`;
      } else if (candidates.length) {
        $("#final-selection-summary").textContent = `La fecha con mayor puntuación al cierre fue ${candidateDates}. El moderador puede proponer otra.`;
      } else {
        $("#final-selection-summary").textContent = "No hubo una fecha con suficientes respuestas favorables para recomendarla automáticamente. El moderador puede proponer otra.";
      }

      const googleCalendarControls = $("#google-calendar-controls");
      googleCalendarControls.classList.toggle("hidden", selectedDates.length === 0);
      if (selectedDates.length) {
        const calendarIds = state.userSettings.googleCalendarCalendarIds || [];
        const subscribed = calendarIds.includes(state.selectedCalendarId);
        const active = subscribed
          && state.userSettings.googleCalendarEnabled === true;
        const status = state.googleCalendarError || (active
          ? "Estas fechas se sincronizan con Google Calendar al abrir la web, mientras siga vigente tu autorización."
          : subscribed
            ? "La sincronización está pausada. Puedes reanudarla con tu cuenta de Google."
            : "¿Quieres añadir las fechas seleccionadas a tu Google Calendar y mantenerlas al día si cambian?");
        const buttonLabel = state.googleCalendarError
          ? "Volver a autorizar Google Calendar"
          : active ? "Dejar de sincronizar" : subscribed ? "Reanudar sincronización" : "Sí, añadir a Google Calendar";
        googleCalendarControls.innerHTML = `<p>${escapeHtml(status)}</p><button class="button${active ? " danger" : " primary"}" type="button" data-google-calendar-action="toggle">${buttonLabel}</button>`;
      }

      const roundDates = Array.isArray(state.round.availableDates) && state.round.availableDates.length
        ? state.round.availableDates
        : allRoundDates();
      const selectableDates = roundDates.filter(date => isVoteDateAllowed(date));
      $("#moderator-selection").classList.toggle("hidden", !canManage());
      $("#moderator-date-options").innerHTML = canManage()
        ? selectableDates.length
          ? selectableDates.map(date =>
              `<label class="checkbox-row"><input class="final-date" type="checkbox" value="${date}" ${selectedDates.includes(date) ? "checked" : ""}> ${escapeHtml(fullDateFormatter.format(parseDate(date)))}</label>`
            ).join("")
          : '<p class="empty">No hay días disponibles para proponer. Un moderador puede desbloquear un día pasado desde Gestionar.</p>'
        : "";
      $("#selection-history").innerHTML = state.selectionHistory.map(entry => {
        const selected = (entry.selected || []).map(date => fullDateFormatter.format(parseDate(date))).join(", ");
        const previous = (entry.previous || []).map(date => fullDateFormatter.format(parseDate(date))).join(", ");
        if (entry.entryType !== "proposal") {
          const isCurrentLegacyProposal = entry.changed === true
            && state.selectionHistory[state.selectionHistory.length - 1]?.id === entry.id
            && entry.moderatorUid === state.round.selectionFinalizedBy
            && (entry.selected || []).join("|") === (state.round.selectedDates || []).join("|")
            && !state.round.acceptedProposalId;
          const migrateButton = canManage() && isCurrentLegacyProposal && state.members.length > 1
            ? `<button class="button primary" type="button" data-migrate-proposal-id="${escapeHtml(entry.id)}">Someter esta propuesta a votación</button>`
            : "";
          return `<article class="rank-item proposal-item"><strong>${entry.changed ? "El moderador propuso otra fecha" : "Propuesta del moderador"}</strong><p>${entry.changed ? `De ${escapeHtml(previous || "ninguna")} a ` : ""}${escapeHtml(selected)}</p><p>${escapeHtml(entry.reason || "Sin motivo indicado")} · ${escapeHtml(entry.moderatorName || "Moderador")}</p>${migrateButton}</article>`;
        }
        const yesVotes = Array.isArray(entry.yesVotes) ? entry.yesVotes : [];
        const noVotes = Array.isArray(entry.noVotes) ? entry.noVotes : [];
        const authorIsMember = state.members.some(member => member.uid === entry.moderatorUid);
        const eligibleCount = Math.max(0, state.members.length - (authorIsMember ? 1 : 0));
        const remainingVotes = Math.max(0, eligibleCount - yesVotes.length - noVotes.length);
        const alreadyVoted = yesVotes.includes(state.user.uid) || noVotes.includes(state.user.uid);
        const isCurrentSelection = (entry.previous || []).join("|")
          === (state.round.selectedDates || []).join("|");
        const proposalHasLockedDate = (entry.selected || []).some(date => !isVoteDateAllowed(date));
        const canVote = entry.status === "pending"
          && state.round.status === "closed"
          && isCurrentSelection
          && !proposalHasLockedDate
          && state.user.uid !== entry.moderatorUid
          && state.members.some(member => member.uid === state.user.uid)
          && !alreadyVoted;
        const statusText = entry.status === "approved"
          ? entry.votingMode === "unanimous"
            ? `Aprobada por unanimidad (${yesVotes.length} a favor, ${noVotes.length} en contra). Selección final actualizada: ${selected}.`
            : `Aprobada por mayoría (${yesVotes.length} a favor, ${noVotes.length} en contra). Selección final actualizada: ${selected}.`
          : entry.status === "rejected"
            ? `Rechazada (${yesVotes.length} a favor, ${noVotes.length} en contra). Se mantiene la selección actual: ${previous || "ninguna"}.`
            : !isCurrentSelection
              ? "Esta propuesta ya no corresponde a las fechas actuales."
              : proposalHasLockedDate
                ? "La propuesta incluye un día pasado bloqueado. Pide al moderador que lo desbloquee antes de votar."
              : entry.status === "pending"
                ? entry.votingMode === "unanimous"
                  ? `Votación unánime: ${yesVotes.length} a favor, ${noVotes.length} en contra${remainingVotes ? ` y ${remainingVotes} por votar` : ""}. Solo se aprobará si todos votan a favor.`
                  : `En votación: ${yesVotes.length} a favor, ${noVotes.length} en contra${remainingVotes ? ` y ${remainingVotes} por votar` : ""}.`
                : "Estado de la propuesta no disponible.";
        const voterMessage = entry.status !== "pending" || !isCurrentSelection
          ? ""
          : state.user.uid === entry.moderatorUid
            ? "<p>No puedes votar tu propia propuesta.</p>"
            : proposalHasLockedDate
              ? "<p>Esta votación está pausada hasta que un moderador desbloquee el día pasado.</p>"
            : yesVotes.includes(state.user.uid)
              ? "<p>Has aceptado esta propuesta.</p>"
              : noVotes.includes(state.user.uid)
                ? "<p>Has rechazado esta propuesta.</p>"
                : "";
        const voteButtons = canVote
          ? `<div class="proposal-vote-actions"><button class="button primary" type="button" data-proposal-id="${escapeHtml(entry.id)}" data-selection-vote="yes">Aceptar propuesta</button><button class="button danger" type="button" data-proposal-id="${escapeHtml(entry.id)}" data-selection-vote="no">Rechazar propuesta</button></div>`
          : "";
        return `<article class="rank-item proposal-item"><strong>El moderador propone una nueva fecha</strong><p>De ${escapeHtml(previous || "ninguna")} a ${escapeHtml(selected)}</p><p>${escapeHtml(entry.reason || "Sin motivo indicado")} · ${escapeHtml(entry.moderatorName || "Moderador")}</p><p class="proposal-status">${escapeHtml(statusText)}</p>${voterMessage}${voteButtons}</article>`;
      }).join("");
      $("#selection-history").querySelectorAll("[data-selection-vote]").forEach(button => {
        button.addEventListener("click", () => {
          const proposal = state.selectionHistory.find(entry => entry.id === button.dataset.proposalId);
          if (proposal) voteOnSelectionProposal(proposal, button.dataset.selectionVote === "yes");
        });
      });
      $("#selection-history").querySelectorAll("[data-migrate-proposal-id]").forEach(button => {
        button.addEventListener("click", () => {
          const proposal = state.selectionHistory.find(entry => entry.id === button.dataset.migrateProposalId);
          if (proposal) migrateLegacySelectionProposal(proposal);
        });
      });
    }

    async function migrateLegacySelectionProposal(entry) {
      if (!canManage() || !entry?.id || !state.round || state.round.status !== "closed") return;
      const previousDates = entry.previous || [];
      const proposedDates = entry.selected || [];
      const previousText = previousDates.map(date => fullDateFormatter.format(parseDate(date))).join(", ");
      const proposedText = proposedDates.map(date => fullDateFormatter.format(parseDate(date))).join(", ");
      const confirmed = await showActionDialog({
        title: "Someter la propuesta a votación",
        message: `Esta propuesta ya se aplicó. ¿Quieres volver temporalmente a ${previousText || "ninguna fecha"} mientras el grupo vota? Si obtiene mayoría, se aplicará ${proposedText}; si no, se mantendrán las fechas anteriores.`,
        confirmLabel: "Iniciar votación"
      });
      if (!confirmed) return;
      const historyRef = doc(db, "calendars", state.selectedCalendarId, "selectionHistory", entry.id);
      const roundRef = doc(db, "calendars", state.selectedCalendarId, "rounds", state.round.roundId);
      const calendarRef = doc(db, "calendars", state.selectedCalendarId);
      try {
        await runTransaction(db, async transaction => {
          const [historySnapshot, roundSnapshot, calendarSnapshot] = await Promise.all([
            transaction.get(historyRef),
            transaction.get(roundRef),
            transaction.get(calendarRef)
          ]);
          if (!historySnapshot.exists() || !roundSnapshot.exists() || !calendarSnapshot.exists()) {
            throw new Error("La propuesta o el periodo ya no existe.");
          }
          const currentEntry = historySnapshot.data();
          const currentRound = roundSnapshot.data();
          if (currentEntry.entryType === "proposal"
              || currentRound.status !== "closed"
              || (currentRound.selectedDates || []).join("|") !== (currentEntry.selected || []).join("|")
              || currentRound.selectionFinalizedBy !== currentEntry.moderatorUid
              || currentRound.acceptedProposalId) {
            throw new Error("La propuesta ya no es la fecha final actual y no se puede someter a votación.");
          }
          if (Number(calendarSnapshot.data().memberCount) <= 1) {
            throw new Error("Hace falta al menos otra persona en el calendario para poder votar la propuesta.");
          }
          transaction.update(historyRef, {
            entryType: "proposal", status: "pending", votingMode: "majority",
            yesVotes: [], noVotes: [], resolvedAt: null
          });
          transaction.update(roundRef, {
            selectedDates: currentEntry.previous,
            pendingProposalId: entry.id,
            selectionNoticeSentAt: null
          });
        });
        showNotice("La propuesta está pendiente de votación. Las fechas anteriores se mantienen mientras el grupo decide.", true);
      } catch (error) {
        console.error("No se pudo iniciar la votación de la propuesta anterior.", error);
        showError(friendlyErrorMessage(error, "No se pudo iniciar la votación. Comprueba los permisos del calendario e inténtalo de nuevo."));
      }
    }

    async function voteOnSelectionProposal(proposal, approve) {
      if (!proposal?.id || !state.user || !state.round || state.round.status !== "closed") return;
      const calendarId = state.selectedCalendarId;
      const roundId = proposal.roundId;
      const proposalRef = doc(db, "calendars", calendarId, "selectionHistory", proposal.id);
      const roundRef = doc(db, "calendars", calendarId, "rounds", roundId);
      const calendarRef = doc(db, "calendars", calendarId);
      try {
        let result = "pending";
        let yesVoteCount = 0;
        let noVoteCount = 0;
        let acceptedProposal = null;
        await runTransaction(db, async transaction => {
          result = "pending";
          yesVoteCount = 0;
          noVoteCount = 0;
          acceptedProposal = null;
          const [proposalSnapshot, roundSnapshot, calendarSnapshot] = await Promise.all([
            transaction.get(proposalRef),
            transaction.get(roundRef),
            transaction.get(calendarRef)
          ]);
          if (!proposalSnapshot.exists() || !roundSnapshot.exists() || !calendarSnapshot.exists()) {
            throw new Error("La propuesta o el periodo ya no existe.");
          }
          const currentProposal = proposalSnapshot.data();
          const currentRound = roundSnapshot.data();
          if (currentProposal.status !== "pending") throw new Error("Esta propuesta ya se ha resuelto.");
          if (currentProposal.moderatorUid === state.user.uid) throw new Error("No puedes votar tu propia propuesta.");
          if ((currentProposal.selected || []).some(date => !isVoteDateAllowed(date, currentRound))) {
            throw new Error("La propuesta incluye un día pasado bloqueado. Pide al moderador que lo desbloquee antes de votar.");
          }
          if (currentRound.status !== "closed" ||
              (currentRound.selectedDates || []).join("|") !== (currentProposal.previous || []).join("|")) {
            throw new Error("La propuesta ya no coincide con las fechas actuales y no puede aplicarse.");
          }
          const yesVotes = Array.isArray(currentProposal.yesVotes) ? [...currentProposal.yesVotes] : [];
          const noVotes = Array.isArray(currentProposal.noVotes) ? [...currentProposal.noVotes] : [];
          if (yesVotes.includes(state.user.uid) || noVotes.includes(state.user.uid)) {
            throw new Error("Ya has votado esta propuesta.");
          }
          if (!state.members.some(member => member.uid === state.user.uid)) {
            throw new Error("Ya no perteneces a este calendario y no puedes votar.");
          }
          (approve ? yesVotes : noVotes).push(state.user.uid);
          const moderatorMembershipSnapshot = await transaction.get(
            doc(db, "calendars", calendarId, "members", currentProposal.moderatorUid)
          );
          const eligibleCount = Math.max(
            0,
            Number(calendarSnapshot.data().memberCount) - (moderatorMembershipSnapshot.exists() ? 1 : 0)
          );
          yesVoteCount = yesVotes.length;
          noVoteCount = noVotes.length;
          result = selectionProposalOutcome(currentProposal.votingMode, yesVotes, noVotes, eligibleCount);
          transaction.update(proposalRef, {
            yesVotes,
            noVotes,
            status: result,
            resolvedAt: result === "pending" ? null : serverTimestamp()
          });
          if (result === "approved") {
            acceptedProposal = { ...currentProposal, id: proposal.id };
            transaction.update(roundRef, {
              selectedDates: currentProposal.selected,
              selectionFinalizedAt: serverTimestamp(),
              selectionFinalizedBy: currentProposal.moderatorUid,
              selectionReason: currentProposal.reason,
              selectionNoticeSentAt: null,
              acceptedProposalId: proposal.id,
              pendingProposalId: null
            });
          } else if (result === "rejected" && currentRound.pendingProposalId === proposal.id) {
            transaction.update(roundRef, { pendingProposalId: null });
          }
        });
        if (acceptedProposal && state.selectedCalendarId === calendarId) {
          const currentRound = state.rounds.find(round => round.roundId === roundId);
          if (currentRound) {
            const updatedRound = acceptedSelectionProposalRound(currentRound, acceptedProposal);
            state.rounds = state.rounds.map(round =>
              round.roundId === roundId ? updatedRound : round
            );
            if (state.round?.roundId === roundId) {
              state.round = updatedRound;
              scheduleCalendarDraw();
            }
          }
        }
        const proposedDates = (proposal.selected || [])
          .map(date => fullDateFormatter.format(parseDate(date))).join(", ");
        const previousDates = (proposal.previous || [])
          .map(date => fullDateFormatter.format(parseDate(date))).join(", ") || "ninguna fecha final";
        showNotice(result === "approved"
          ? `Propuesta aprobada (${yesVoteCount} a favor, ${noVoteCount} en contra). Selección final actualizada: ${proposedDates}.`
          : result === "rejected"
            ? `Propuesta rechazada (${yesVoteCount} a favor, ${noVoteCount} en contra). Se mantiene la selección actual: ${previousDates}.`
            : `Voto registrado (${yesVoteCount} a favor, ${noVoteCount} en contra). La propuesta sigue pendiente de más votos.`, true);
      } catch (error) {
        console.error("No se pudo votar la propuesta de fecha.", error);
        showError(friendlyErrorMessage(error, "No se pudo registrar tu voto. Comprueba que sigues siendo miembro del calendario e inténtalo de nuevo."));
      }
    }

    async function confirmSelection() {
      if (!canManage() || !state.round || state.round.status !== "closed") return;
      if (state.selectionHistory.some(entry =>
        entry.entryType === "proposal"
        && entry.roundId === state.round.roundId
        && entry.status === "pending"
        && (entry.previous || []).join("|") === (state.round.selectedDates || []).join("|")
      )) {
        showError("Ya hay una propuesta de fecha pendiente. Espera a que el grupo la resuelva antes de enviar otra.");
        return;
      }
      if (!state.members.some(member => member.uid !== state.user.uid)) {
        showError("Hace falta al menos otra persona en el calendario para poder votar la propuesta.");
        return;
      }
      const selectedDates = [...$("#moderator-date-options").querySelectorAll(".final-date:checked")].map(input => input.value).sort();
      if (!selectedDates.length) {
        showError("Elige al menos una fecha para proponer.");
        return;
      }
      const requiredDateCount = Math.max(1, Number(state.calendar?.finalDateCount || 1));
      if (selectedDates.length !== requiredDateCount) {
        showError(`Debes elegir exactamente ${requiredDateCount} ${requiredDateCount === 1 ? "fecha" : "fechas"} para esta propuesta.`);
        return;
      }
      if (selectedDates.some(date => !isVoteDateAllowed(date))) {
        showError("La propuesta incluye un día pasado bloqueado. Pide a un moderador que lo desbloquee primero.");
        return;
      }
      const previous = state.round.selectedDates || [];
      if (state.round.selectionFinalizedAt && previous.join("|") === selectedDates.join("|")) {
        showNotice("La propuesta del moderador no ha cambiado.");
        return;
      }
      const reason = $("#selection-reason").value.trim();
      const proposedDates = selectedDates.map(date => fullDateFormatter.format(parseDate(date))).join(", ");
      const confirmed = await showActionDialog({
        title: "Proponer otra fecha",
        message: `¿Quieres proponer ${proposedDates} como fecha final para el grupo?`,
        confirmLabel: "Guardar propuesta"
      });
      if (!confirmed) return;
      const historyEntry = {
        entryType: "proposal", status: "pending", yesVotes: [], noVotes: [], resolvedAt: null,
        votingMode: $("#proposal-unanimous").checked ? "unanimous" : "majority",
        roundId: state.round.roundId, selected: selectedDates, previous,
        changed: true,
        reason, moderatorUid: state.user.uid, moderatorName: state.user.displayName || state.user.email,
        changedAt: serverTimestamp()
      };
      try {
        await addDoc(collection(db, "calendars", state.selectedCalendarId, "selectionHistory"), historyEntry);
        $("#selection-reason").value = "";
        $("#proposal-unanimous").checked = false;
        showNotice(historyEntry.votingMode === "unanimous"
          ? `Propuesta enviada para votación unánime: ${proposedDates}. Todos deben votar a favor para aplicarla.`
          : `Propuesta enviada al grupo para votar: ${proposedDates}. Las fechas actuales no cambiarán hasta que se apruebe por mayoría.`, true);
      } catch (error) {
        console.error("No se pudo guardar la propuesta de fecha.", error);
        showError(friendlyErrorMessage(error, "No se pudo guardar la propuesta del moderador. Comprueba que tienes permisos de moderación y vuelve a intentarlo."));
      }
    }

    function openAvailability(date) {
      if (!state.round || state.round.status === "closed") {
        showNotice("Este periodo esta cerrado. Los dias son de solo lectura; usa los mensajes y documentos para coordinarte.");
        return;
      }
      state.selectedDate = date;
      const request = activeOwnLateRequest();
      const provisional = state.provisionalAvailability.find(item =>
        item.roundId === state.round?.roundId && item.date === date &&
        item.playerId === state.user.uid && request && item.requestId === request.id
      );
      const record = provisional || state.availability.find(item =>
        item.date === date && item.playerId === state.user.uid && item.roundId === state.round?.roundId && availabilityIsVisible(item)
      );
      $("#availability-date").textContent = fullDateFormatter.format(parseDate(date));
      $("#availability-status").value = record?.status || "none";
      $("#availability-note").value = record?.note || "";
      $("#availability-error").textContent = "";
      const editable = canEditAvailability() && isVoteDateAllowed(date);
      $("#availability-status").disabled = !editable;
      $("#availability-note").disabled = !editable;
      $("#save-availability").disabled = !editable;
      $("#delete-availability").disabled = !record || !editable;
      const lockMessage = !isVoteDateAllowed(date)
        ? voteDateLockMessage(date)
        : !canEditAvailability()
          ? "El plazo está cerrado. Solicita al moderador que reabra el periodo."
          : "";
      $("#availability-lock-message").textContent = lockMessage;
      $("#availability-lock-message").classList.toggle("hidden", !lockMessage);
      const ownDayNote = state.dayNotes.find(item =>
        item.roundId === state.round?.roundId && item.date === date && item.authorUid === state.user.uid
      );
      $("#day-note-input").value = ownDayNote?.text || "";
      $("#day-note-error").textContent = "";
      renderDayNotes(date);
      $("#availability-dialog").showModal();
    }

    function renderDayNotes(date) {
      const section = $("#day-notes-section");
      if (!section || !state.round) return;
      const hasVotes = state.availability.some(item =>
        item.roundId === state.round.roundId && item.date === date
        && item.status !== "none" && availabilityIsVisible(item)
      ) || (state.round.selectedDates || []).includes(date)
        || (state.round.candidateDates || []).includes(date);
      section.classList.toggle("hidden", !hasVotes);
      if (!hasVotes) return;
      const notes = state.dayNotes
        .filter(item => item.roundId === state.round.roundId && item.date === date)
        .sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));
      $("#day-notes-list").innerHTML = notes.length
        ? notes.map(note => {
            const canDelete = note.authorUid === state.user.uid || canManage();
            return `<article class="day-note"><div class="day-note-heading"><strong>${escapeHtml(note.authorName || "Participante")}</strong>${canDelete ? `<button class="button subtle delete-day-note" type="button" data-id="${escapeHtml(note.id)}">Eliminar</button>` : ""}</div><p>${escapeHtml(note.text)}</p></article>`;
          }).join("")
        : '<p class="empty">Todavía no hay recordatorios para este día.</p>';
      const ownNote = notes.find(note => note.authorUid === state.user.uid);
      $("#save-day-note").textContent = ownNote ? "Guardar cambios" : "Añadir recordatorio";
    }

    async function saveDayNote() {
      const date = state.selectedDate;
      const round = state.round;
      const text = $("#day-note-input").value.trim();
      $("#day-note-error").textContent = "";
      if (!round || round.status === "closed") {
        $("#day-note-error").textContent = "Este periodo esta cerrado. Los recordatorios de dia son de solo lectura.";
        return;
      }
      if (!round || !date || !state.user || !text || text.length > 1000) {
        $("#day-note-error").textContent = "Escribe un recordatorio de hasta 1000 caracteres.";
        return;
      }
      const hasVotes = state.availability.some(item =>
        item.roundId === round.roundId && item.date === date
        && item.status !== "none" && availabilityIsVisible(item)
      ) || (round.selectedDates || []).includes(date) || (round.candidateDates || []).includes(date);
      if (!hasVotes) {
        $("#day-note-error").textContent = "Solo se pueden añadir recordatorios a días que hayan recibido votos.";
        return;
      }
      const noteRef = doc(db, "calendars", state.selectedCalendarId, "dayNotes", `${round.roundId}__${date}__${state.user.uid}`);
      const existing = state.dayNotes.find(item =>
        item.roundId === round.roundId && item.date === date && item.authorUid === state.user.uid
      );
      const button = $("#save-day-note");
      button.disabled = true;
      try {
        if (existing) {
          await updateDoc(noteRef, { text, updatedAt: serverTimestamp() });
        } else {
          await setDoc(noteRef, {
            roundId: round.roundId,
            date,
            authorUid: state.user.uid,
            authorName: state.user.displayName || state.user.email,
            text,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        }
        $("#day-note-error").textContent = "";
        showNotice(`Recordatorio guardado para el ${fullDateFormatter.format(parseDate(date))}.`, true);
      } catch (error) {
        console.error("No se pudo guardar el recordatorio del día.", error);
        $("#day-note-error").textContent = friendlyErrorMessage(error, "No se pudo guardar el recordatorio. Comprueba que sigues siendo miembro del calendario e inténtalo de nuevo.");
      } finally {
        button.disabled = false;
      }
    }

    async function deleteDayNote(noteId) {
      const note = state.dayNotes.find(item => item.id === noteId);
      if (!note || (note.authorUid !== state.user.uid && !canManage())) return;
      if (state.round?.status === "closed") {
        $("#day-note-error").textContent = "Este periodo esta cerrado. Los recordatorios de dia son de solo lectura.";
        return;
      }
      const dateLabel = fullDateFormatter.format(parseDate(note.date));
      const confirmed = await showActionDialog({
        title: "Eliminar recordatorio",
        message: `¿Eliminar el recordatorio de ${note.authorName || "este participante"} para el ${dateLabel}?`,
        confirmLabel: "Eliminar",
        danger: true
      });
      if (!confirmed) return;
      try {
        await deleteDoc(doc(db, "calendars", state.selectedCalendarId, "dayNotes", note.id));
        if (note.authorUid === state.user.uid) $("#day-note-input").value = "";
        showNotice(`Recordatorio del ${dateLabel} eliminado.`, true);
      } catch (error) {
        console.error("No se pudo eliminar el recordatorio del día.", error);
        $("#day-note-error").textContent = friendlyErrorMessage(error, "No se pudo eliminar el recordatorio. Actualiza el calendario y vuelve a intentarlo.");
      }
    }

    async function saveAvailability(event, deletionConfirmed = false) {
      event.preventDefault();
      const status = $("#availability-status").value;
      const date = state.selectedDate;
      const calendarId = state.selectedCalendarId;
      const roundId = state.round.roundId;
      const note = $("#availability-note").value.trim();
      if (status === "cond" && !note) {
        $("#availability-error").textContent = "Las marcas CONDICIONES requieren una nota obligatoria.";
        $("#availability-note").focus();
        return false;
      }
      if (!canEditAvailability()) {
        $("#availability-error").textContent = state.round.status === "closed"
          ? "El periodo está cerrado. Solicita al moderador que lo reabra para modificar los días."
          : "El plazo está cerrado. Solicita al moderador que reabra el periodo.";
        return false;
      }
      if (!isVoteDateAllowed(date)) {
        $("#availability-error").textContent = voteDateLockMessage(date);
        return false;
      }
      const hasExistingMark = state.availability.some(item =>
        item.date === date && item.playerId === state.user.uid &&
        item.roundId === roundId && availabilityIsVisible(item)
      ) || state.provisionalAvailability.some(item =>
        item.date === date && item.playerId === state.user.uid &&
        item.roundId === roundId && item.status !== "none"
      );
      if (status === "none" && hasExistingMark && !deletionConfirmed) {
        const confirmed = await showActionDialog({
          title: "Borrar marca",
          message: `¿Quieres borrar tu marca del ${fullDateFormatter.format(parseDate(date))}?`,
          confirmLabel: "Borrar marca",
          danger: true
        });
        if (!confirmed) return false;
      }
      const participationRef = doc(db, "calendars", calendarId, "participation", `${roundId}__${state.user.uid}`);
      const availabilityRef = doc(db, "calendars", calendarId, "availability", `${roundId}__${date}__${state.user.uid}`);
      try {
        const pendingRequest = activeOwnLateRequest();
        if (needsProvisionalLateMarks(pendingRequest)) {
          await setDoc(doc(db, "calendars", calendarId, "provisionalAvailability", `${roundId}__${date}__${state.user.uid}`), {
            roundId, date, playerId: state.user.uid, playerName: state.user.displayName || state.user.email,
            status, note: status === "none" ? "" : note,
            requestId: pendingRequest.id, requestAt: pendingRequest.requestedAt,
            updatedAt: serverTimestamp()
          });
          $("#availability-dialog").close();
          if (status === "none" && hasExistingMark) showNotice("Tu marca se ha borrado correctamente.", true);
          return true;
        }
        await runTransaction(db, async transaction => {
          const participationSnapshot = await transaction.get(participationRef);
          const availabilitySnapshot = await transaction.get(availabilityRef);
          const existing = participationSnapshot.exists() ? participationSnapshot.data() : null;
          const marked = new Set(Array.isArray(existing?.markedDates) ? existing.markedDates : []);
          if (status === "none") {
            marked.delete(date);
            if (availabilitySnapshot.exists()) transaction.delete(availabilityRef);
          } else {
            marked.add(date);
            transaction.set(availabilityRef, {
              roundId, date, playerId: state.user.uid, playerName: state.user.displayName || state.user.email,
              status, note,
              updatedAt: serverTimestamp()
            });
          }
          if (marked.size || existing) transaction.set(participationRef, {
            roundId, month: roundId, playerId: state.user.uid, markedDates: [...marked].sort(),
            completed: existing?.completed === true,
            submittedAt: existing?.submittedAt || serverTimestamp()
          });
        });
        $("#availability-dialog").close();
        if (status === "none" && hasExistingMark) showNotice("Tu marca se ha borrado correctamente.", true);
        return true;
      } catch (error) {
        console.error("No se pudo guardar la disponibilidad.", error);
        const dateLabel = fullDateFormatter.format(parseDate(date));
        const statusLabel = { yes: "SÍ", cond: "CONDICIONES", no: "NO" }[status] || "disponibilidad";
        const fallback = status === "none"
          ? `No se pudo borrar tu marca del ${dateLabel}. Actualiza el calendario y vuelve a intentarlo.`
          : `No se pudo guardar la marca ${statusLabel} del ${dateLabel}. Comprueba que sigues en el calendario y que el periodo permanece abierto; si ya cerró, solicita que lo reabran.`;
        $("#availability-error").textContent = friendlyErrorMessage(error, fallback);
        return false;
      }
    }

    async function deleteAvailability() {
      const confirmed = await showActionDialog({
        title: "Borrar marca",
        message: `¿Quieres borrar tu marca del ${fullDateFormatter.format(parseDate(state.selectedDate))}?`,
        confirmLabel: "Borrar marca",
        danger: true
      });
      if (!confirmed) return;
      $("#availability-status").value = "none";
      $("#availability-note").value = "";
      await saveAvailability({ preventDefault() {} }, true);
    }

    async function saveSettings(event) {
      event.preventDefault();
      const previousDays = Number($("#previous-days").value);
      const nextDays = Number($("#next-days").value);
      const finalDateCount = Number($("#manage-final-date-count").value);
      if (!Number.isInteger(previousDays) || previousDays < 0 || previousDays > 31 ||
          !Number.isInteger(nextDays) || nextDays < 0 || nextDays > 31) {
        $("#manage-error").textContent = "Elige un valor entre 0 y 31 días.";
        return;
      }
      if (!Number.isInteger(finalDateCount) || finalDateCount < 1 || finalDateCount > 31) {
        $("#manage-error").textContent = "El número de fechas finales debe estar entre 1 y 31.";
        $("#manage-final-date-count").focus();
        return;
      }
      let deadlineUpdate = null;
      const deadlineValue = $("#round-deadline-edit").value;
      if (deadlineValue && state.round && state.round.status !== "closed") {
        const deadlineAt = new Date(`${deadlineValue}:00Z`);
        const start = parseDate(state.round.startDate);
        const end = parseDate(state.round.endDate);
        const endExclusive = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() + 1));
        if (deadlineAt < start || deadlineAt >= endExclusive) {
          $("#manage-error").textContent = "El cierre debe quedar dentro de las fechas del periodo.";
          return;
        }
        deadlineUpdate = deadlineAt;
      }
      try {
        await updateDoc(doc(db, "calendars", state.selectedCalendarId), {
          name: $("#manage-calendar-name").value.trim(),
          previousDays, nextDays,
          finalDateCount,
          extraDates: state.extraDates,
          linkEnabled: $("#link-enabled").checked
        });
        if (deadlineUpdate) {
          await updateDoc(doc(db, "calendars", state.selectedCalendarId, "rounds", state.round.roundId), {
            deadlineAt: deadlineUpdate, deadlineUpdatedBy: state.user.uid, deadlineUpdatedAt: serverTimestamp()
          });
        }
        $("#manage-error").textContent = "";
        $("#manage-dialog").close();
        showNotice("Configuración guardada correctamente.", true);
      } catch (error) {
        console.error("No se pudo guardar la configuración.", error);
        $("#manage-error").textContent = friendlyErrorMessage(error, "No se pudieron guardar los cambios. Comprueba tu conexión y vuelve a intentarlo.");
      }
    }

    async function updateLinkEnabled() {
      const checkbox = $("#link-enabled");
      const enabled = checkbox.checked;
      checkbox.disabled = true;
      $("#manage-error").textContent = enabled
        ? "Activando las solicitudes por enlace…"
        : "Desactivando las solicitudes por enlace…";
      try {
        await updateDoc(doc(db, "calendars", state.selectedCalendarId), { linkEnabled: enabled });
        if (state.calendar) state.calendar = { ...state.calendar, linkEnabled: enabled };
        state.calendars = state.calendars.map(calendar =>
          calendar.id === state.selectedCalendarId ? { ...calendar, linkEnabled: enabled } : calendar
        );
        $("#manage-error").textContent = enabled
          ? "Enlace activado. Ya puedes copiarlo o generar el QR."
          : "Solicitudes por enlace desactivadas.";
      } catch (error) {
        console.error("No se pudo actualizar el acceso por enlace.", error);
        checkbox.checked = !enabled;
        $("#manage-error").textContent = friendlyErrorMessage(error, "No se pudo actualizar el acceso por enlace. Comprueba tu conexión e inténtalo de nuevo.");
      } finally {
        checkbox.disabled = false;
      }
    }

    function renderExtraDates() {
      $("#extra-dates-list").innerHTML = state.extraDates.length
        ? state.extraDates.map((date, index) => `<div class="extra-date-row"><span>${escapeHtml(fullDateFormatter.format(parseDate(date)))}</span><button class="button subtle remove-extra" type="button" data-index="${index}">Quitar</button></div>`).join("")
        : '<p class="empty">No hay fechas sueltas añadidas.</p>';
      $("#extra-dates-list").querySelectorAll(".remove-extra").forEach(button => button.addEventListener("click", async () => {
        const date = state.extraDates[Number(button.dataset.index)];
        const confirmed = await showActionDialog({
          title: "Quitar fecha",
          message: `¿Quitar la fecha ${fullDateFormatter.format(parseDate(date))} de los cambios pendientes?`,
          confirmLabel: "Quitar fecha",
          danger: true
        });
        if (!confirmed) return;
        state.extraDates.splice(Number(button.dataset.index), 1);
        renderExtraDates();
      }));
    }

    function renderPastDateUnlocks() {
      const round = state.round;
      const input = $("#past-date-unlock");
      const button = $("#unlock-past-date");
      const today = dateKey(new Date());
      const dateKeys = round?.dateVotingExpiresAt && typeof round.dateVotingExpiresAt === "object"
        ? Object.keys(round.dateVotingExpiresAt).sort()
        : [];
      const pastDates = dateKeys.filter(date => date < today);
      input.min = pastDates[0] || "";
      input.max = pastDates[pastDates.length - 1] || "";
      input.disabled = !pastDates.length;
      button.disabled = !pastDates.length || !input.value;
      const unlocked = Array.isArray(round?.unlockedPastDates) ? round.unlockedPastDates : [];
      $("#unlocked-past-dates").innerHTML = unlocked.length
        ? [...unlocked].sort().map(date => `<div class="extra-date-row"><span>${escapeHtml(fullDateFormatter.format(parseDate(date)))}</span><button class="button subtle relock-past-date" type="button" data-date="${escapeHtml(date)}">Volver a bloquear</button></div>`).join("")
        : '<p class="empty">No hay días pasados desbloqueados.</p>';
      $("#unlocked-past-dates").querySelectorAll(".relock-past-date").forEach(control =>
        control.addEventListener("click", () => updatePastDateUnlock(control.dataset.date, false))
      );
      $("#past-date-unlock-error").textContent = "";
    }

    async function updatePastDateUnlock(date, unlock) {
      const round = state.round;
      if (!canManage() || !round || !date) return;
      if (!round.dateVotingExpiresAt?.[date]) {
        $("#past-date-unlock-error").textContent = "La fecha no pertenece a este periodo o el periodo aún se está actualizando.";
        return;
      }
      if (date >= dateKey(new Date())) {
        $("#past-date-unlock-error").textContent = "Solo puedes desbloquear fechas anteriores a hoy.";
        return;
      }
      const current = Array.isArray(round.unlockedPastDates) ? round.unlockedPastDates : [];
      if (unlock && current.includes(date)) {
        $("#past-date-unlock-error").textContent = "Ese día ya está desbloqueado.";
        return;
      }
      if (!unlock && !current.includes(date)) return;
      if (!unlock) {
        const confirmed = await showActionDialog({
          title: "Volver a bloquear el día",
          message: `¿Bloquear de nuevo el ${fullDateFormatter.format(parseDate(date))}? Se conservarán las marcas existentes, pero no se podrán añadir ni cambiar votos.`,
          confirmLabel: "Bloquear día",
          danger: true
        });
        if (!confirmed) return;
      }
      const updatedDates = unlock ? [...current, date].sort() : current.filter(item => item !== date);
      try {
        await updateDoc(doc(db, "calendars", state.selectedCalendarId, "rounds", round.roundId), {
          unlockedPastDates: updatedDates
        });
        const updatedRound = { ...round, unlockedPastDates: updatedDates };
        state.round = updatedRound;
        state.rounds = state.rounds.map(item => item.roundId === round.roundId ? updatedRound : item);
        $("#past-date-unlock").value = "";
        renderPastDateUnlocks();
        scheduleCalendarDraw();
        showNotice(unlock
          ? `El ${fullDateFormatter.format(parseDate(date))} se ha desbloqueado para votar.`
          : `El ${fullDateFormatter.format(parseDate(date))} vuelve a estar bloqueado.`, true);
      } catch (error) {
        console.error("No se pudo actualizar el bloqueo de la fecha.", error);
        $("#past-date-unlock-error").textContent = friendlyErrorMessage(error, "No se pudo cambiar el bloqueo. Comprueba que tienes permisos de moderación e inténtalo de nuevo.");
      }
    }

    async function sendInvitation(event) {
      event.preventDefault();
      const email = $("#invite-email").value.trim().toLowerCase();
      const role = canManage() ? $("#invite-role").value : "member";
      const button = $("#invite-form button[type=submit]");
      if (!email || email === state.user.email.trim().toLowerCase()) {
        $("#invite-error").textContent = "Indica el correo de otra persona.";
        return;
      }
      if (state.members.some(member => String(member.email || "").toLowerCase() === email)) {
        $("#invite-error").textContent = "Esa persona ya pertenece al calendario.";
        return;
      }
      button.disabled = true;
      try {
        const inviteRef = doc(db, "calendars", state.selectedCalendarId, "invitations", email);
        await setDoc(inviteRef, {
          email, role, status: "pending", invitedBy: state.user.uid, invitedAt: serverTimestamp()
        });
        $("#invite-email").value = "";
        const calendarName = state.calendar?.name || "un calendario";
        const link = `${location.origin}${location.pathname}?calendar=${encodeURIComponent(state.selectedCalendarId)}`;
        const subject = encodeURIComponent(`Invitación a «${calendarName}»`);
        const body = encodeURIComponent(
          `Hola:\n\nTe invito a participar en «${calendarName}».\n\n`
          + `Abre este enlace, inicia sesión con ${email} y solicita acceso:\n${link}\n\n`
          + "El propietario o un moderador tendrá que aprobar tu solicitud."
        );
        const mailLink = document.createElement("a");
        mailLink.href = `mailto:${email}?subject=${subject}&body=${body}`;
        mailLink.rel = "noopener";
        mailLink.click();
        $("#invite-dialog").close();
        showNotice("Invitación registrada. Se abrió el correo electrónico para enviarla a la persona invitada.", true);
      } catch (error) {
        console.error("No se pudo enviar la invitación.", error);
        $("#invite-error").textContent = friendlyErrorMessage(error, "No se pudo enviar la invitación. Puede que ya exista una invitación para ese correo; consulta con un moderador.");
      } finally {
        button.disabled = false;
      }
    }

    async function renderManagementLists() {
      if (!canManage()) return;
      const requestsSnapshot = await getDocs(query(
        collection(db, "calendars", state.selectedCalendarId, "accessRequests"),
        where("status", "==", "pending")
      ));
      state.requests = requestsSnapshot.docs.map(requestDoc => ({ id: requestDoc.id, ...requestDoc.data() }));
      $("#manage-requests-list").innerHTML = state.requests.length
        ? state.requests.map((request, index) => `<div class="request-item"><span>${escapeHtml(request.name)} · ${escapeHtml(request.email)}</span><div class="inline"><button class="button primary approve-request" type="button" data-index="${index}">Aprobar</button><button class="button danger reject-request" type="button" data-index="${index}">Rechazar</button></div></div>`).join("")
        : '<p class="empty">No hay solicitudes pendientes.</p>';
      $("#manage-requests-list").querySelectorAll(".approve-request").forEach(button => button.addEventListener("click", () => approveRequest(state.requests[Number(button.dataset.index)])));
      $("#manage-requests-list").querySelectorAll(".reject-request").forEach(button => button.addEventListener("click", () => rejectRequest(state.requests[Number(button.dataset.index)])));

      $("#members-list").innerHTML = state.members.map((member, index) => {
        const isOwner = member.role === "owner";
        const editable = canManage() && !isOwner;
        const canChangeRole = state.role === "owner" && !isOwner;
        return `<div class="member-row"><div><div class="member-name">${escapeHtml(member.name || "Participante")}${member.uid === state.user.uid ? " (tú)" : ""}</div><div class="member-email">${escapeHtml(member.email || "")}</div></div>
          ${canChangeRole ? `<select class="member-role" data-uid="${escapeHtml(member.uid)}"><option value="member" ${member.role === "member" ? "selected" : ""}>Participante</option><option value="moderator" ${member.role === "moderator" ? "selected" : ""}>Moderador</option></select>` : `<span class="role">${roleLabel(member.role)}</span>`}
          ${editable ? `<button class="button danger remove-member" type="button" data-uid="${escapeHtml(member.uid)}">Quitar</button>` : ""}</div>`;
      }).join("");
      $("#members-list").querySelectorAll(".member-role").forEach(select => select.addEventListener("change", () => changeRole(select.dataset.uid, select.value)));
      $("#members-list").querySelectorAll(".remove-member").forEach(button => button.addEventListener("click", () => removeMember(button.dataset.uid)));
      renderReopenRequests();
    }

    async function approveRequest(request) {
      try {
        const invitationSnapshot = await getDoc(doc(
          db, "calendars", state.selectedCalendarId, "invitations", String(request.email || "").trim().toLowerCase()
        ));
        const approvedRole = invitationSnapshot.exists()
          && invitationSnapshot.data().status === "pending"
          && invitationSnapshot.data().role === "moderator"
          ? "moderator"
          : "member";
        const batch = writeBatch(db);
        batch.set(doc(db, "calendars", state.selectedCalendarId, "members", request.uid), {
          uid: request.uid, email: request.email, name: request.name, role: approvedRole, joinedAt: serverTimestamp()
        });
        batch.update(doc(db, "calendars", state.selectedCalendarId), { memberCount: increment(1) });
        batch.update(doc(db, "calendars", state.selectedCalendarId, "accessRequests", request.uid), {
          status: "approved", reviewedAt: serverTimestamp()
        });
        await batch.commit();
        await renderManagementLists();
        $("#manage-dialog").close();
        showNotice(`Solicitud de acceso de ${request.name || request.email} aprobada como ${roleLabel(approvedRole).toLowerCase()}.`, true);
      } catch (error) {
        console.error("No se pudo aprobar la solicitud.", error);
        showError(friendlyErrorMessage(error, "No se pudo aprobar la solicitud. Actualiza la lista e inténtalo de nuevo."));
      }
    }

    async function rejectRequest(request) {
      try {
        await updateDoc(doc(db, "calendars", state.selectedCalendarId, "accessRequests", request.uid), {
          status: "rejected", reviewedAt: serverTimestamp()
        });
        await renderManagementLists();
        $("#manage-dialog").close();
        showNotice("Solicitud de acceso rechazada.", true);
      } catch (error) {
        console.error("No se pudo rechazar la solicitud.", error);
        showError(friendlyErrorMessage(error, "No se pudo rechazar la solicitud. Actualiza la lista e inténtalo de nuevo."));
      }
    }

    function renderReopenRequests() {
      if (!canManage()) return;
      const requests = state.reopenRequests.filter(request => request.status === "pending");
      $("#manage-reopen-list").innerHTML = requests.length
        ? requests.map((request, index) => `<div class="request-item reopen-request-item"><span>${escapeHtml(request.name)} · ${escapeHtml(request.email)}<br><small>${escapeHtml(request.roundId)}</small></span><div class="reopen-approval-controls">
            <label class="field">Reabrir para<select class="reopen-scope" data-index="${index}"><option value="requester">Solo quien lo solicitó</option><option value="all">Todos los participantes</option></select></label>
            <label class="field">Duración (horas)<input class="reopen-duration" data-index="${index}" type="number" min="1" max="168" step="1" value="24"></label>
            <div class="reopen-approval-actions"><button class="button primary approve-reopen" type="button" data-index="${index}">Aprobar y reabrir</button><button class="button danger reject-reopen" type="button" data-index="${index}">Rechazar</button></div>
          </div></div>`).join("")
        : '<p class="empty">No hay solicitudes tardías.</p>';
      $("#manage-reopen-list").querySelectorAll(".approve-reopen").forEach(button => {
        button.addEventListener("click", () => {
          const index = Number(button.dataset.index);
          const row = button.closest(".reopen-request-item");
          reviewReopenRequest(requests[index], true, {
            scope: row.querySelector(".reopen-scope").value,
            durationHours: row.querySelector(".reopen-duration").value
          });
        });
      });
      $("#manage-reopen-list").querySelectorAll(".reject-reopen").forEach(button =>
        button.addEventListener("click", () => reviewReopenRequest(requests[Number(button.dataset.index)], false))
      );
    }

    async function changeRole(uid, role) {
      try {
        await updateDoc(doc(db, "calendars", state.selectedCalendarId, "members", uid), { role });
        await renderManagementLists();
        $("#manage-dialog").close();
        showNotice("Rol actualizado correctamente.", true);
      } catch (error) {
        console.error("No se pudo cambiar el rol.", error);
        showError(friendlyErrorMessage(error, "No se pudo cambiar el rol. Comprueba que tienes permisos para gestionar participantes."));
      }
    }

    async function removeMember(uid) {
      const confirmed = await showActionDialog({
        title: "Quitar miembro",
        message: "¿Quitar a este miembro del calendario? Sus marcas históricas se conservarán.",
        confirmLabel: "Quitar miembro",
        danger: true
      });
      if (!confirmed) return;
      try {
        const batch = writeBatch(db);
        batch.delete(doc(db, "calendars", state.selectedCalendarId, "members", uid));
        batch.update(doc(db, "calendars", state.selectedCalendarId), { memberCount: increment(-1) });
        await batch.commit();
        await renderManagementLists();
        $("#manage-dialog").close();
        showNotice("Se quitó al miembro del calendario correctamente.", true);
      } catch (error) {
        console.error("No se pudo quitar el miembro.", error);
        showError(friendlyErrorMessage(error, "No se pudo quitar a esta persona. Comprueba que tienes permisos para gestionar participantes."));
      }
    }

    async function deleteCalendar(calendarId = state.selectedCalendarId, fromDashboard = false, triggerButton = null) {
      const calendar = state.calendars.find(item => item.id === calendarId)
        || (state.calendar?.id === calendarId ? { ...state.calendar, role: state.role } : null);
      const isOwner = Boolean(calendar && calendar.ownerUid === state.user?.uid);
      const canLeave = Boolean(
        calendar
        && !isOwner
        && ["member", "moderator"].includes(calendar.role)
      );
      if (!calendarId || (!isOwner && !canLeave)) {
        showError("No se pudo identificar tu participación en este calendario. Actualiza la página e inténtalo de nuevo.");
        return;
      }
      if (state.deletingCalendarIds.has(calendarId)) return;
      state.deletingCalendarIds.add(calendarId);
      if (triggerButton) triggerButton.disabled = true;
      let deletionStep = "iniciando";
      let deletionMarkerSet = false;
      try {
        const confirmed = await showActionDialog({
          title: isOwner ? "Eliminar calendario" : "Salir del calendario",
          message: isOwner
            ? `¿Eliminar «${calendar.name || "este calendario"}» para todos? Se borrarán sus mensajes, documentos, participantes e historial. Esta acción no se puede deshacer.`
            : `¿Quieres salir de «${calendar.name || "este calendario"}» y quitarlo de tu cuenta? Dejarás de participar y el resto de miembros conservará el calendario.`,
          confirmLabel: isOwner ? "Eliminar para todos" : "Salir del calendario",
          danger: true
        });
        if (!confirmed) return;
        const calendarName = calendar.name || "Calendario";
        if (!isOwner) {
          deletionStep = "quitando tu participación";
          const batch = writeBatch(db);
          batch.delete(doc(db, "calendars", calendarId, "members", state.user.uid));
          batch.update(doc(db, "calendars", calendarId), { memberCount: increment(-1) });
          await batch.commit();
          state.calendars = state.calendars.filter(item => item.id !== calendarId);
          writeCachedCalendarIds(state.user.uid, state.calendars.map(item => item.id));
          if (state.selectedCalendarId === calendarId) {
            $("#manage-dialog").close();
            backToCalendars();
          }
          renderDashboard();
          showNotice(`Has salido de «${calendarName}». El calendario sigue disponible para sus miembros.`, true);
          return;
        }
        showNotice(`Eliminando «${calendarName}»…`);
        if (!fromDashboard) $("#manage-dialog").close();
        const subcollections = [
          "availability", "participation", "votes", "selectionHistory", "roundRequests", "provisionalAvailability", "dayNotes",
          "rounds", "invitations", "accessRequests", "attachments", "chat", "directMessages", "members"
        ];
        for (const subcollectionName of subcollections) {
          deletionStep = "marcando temporalmente el calendario para borrarlo";
          await updateDoc(doc(db, "calendars", calendarId), { deletionStartedAt: serverTimestamp() });
          deletionMarkerSet = true;
          deletionStep = `consultando ${subcollectionName}`;
          const snapshot = await getDocs(collection(db, "calendars", calendarId, subcollectionName));
          if (subcollectionName === "members") {
            const recipients = snapshot.docs.filter(item => item.id !== state.user.uid);
            const noticeBody = `El calendario «${calendarName}» fue eliminado por un administrador.`;
            for (let offset = 0; offset < recipients.length; offset += 200) {
              const batch = writeBatch(db);
              recipients.slice(offset, offset + 200).forEach(item => {
                batch.set(doc(
                  db, "users", item.id, "notifications", `calendar-deleted-${calendarId}`
                ), {
                  type: "calendarDeleted",
                  title: "Calendario eliminado",
                  body: noticeBody,
                  calendarId,
                  createdAt: serverTimestamp()
                }, { merge: true });
              });
              await batch.commit();
            }
            for (let offset = 0; offset < snapshot.docs.length; offset += 450) {
              const batch = writeBatch(db);
              snapshot.docs.slice(offset, offset + 450).forEach(item => batch.delete(item.ref));
              await batch.commit();
            }
            continue;
          }
          for (let offset = 0; offset < snapshot.docs.length; offset += 450) {
            deletionStep = `borrando ${subcollectionName}`;
            const batch = writeBatch(db);
            snapshot.docs.slice(offset, offset + 450).forEach(item => batch.delete(item.ref));
            await batch.commit();
          }
        }
        deletionStep = "borrando el calendario";
        await deleteDoc(doc(db, "calendars", calendarId));
        if (state.selectedCalendarId === calendarId) {
          $("#manage-dialog").close();
          backToCalendars();
        }
        state.calendars = state.calendars.filter(item => item.id !== calendarId);
        writeCachedCalendarIds(state.user.uid, state.calendars.map(item => item.id));
        renderDashboard();
        showNotice(`Calendario «${calendarName}» eliminado correctamente.`, true);
      } catch (error) {
        console.error(`No se pudo eliminar completamente el calendario ${calendarId} al ${deletionStep}.`, error);
        if (deletionMarkerSet) {
          try {
            await updateDoc(doc(db, "calendars", calendarId), { deletionStartedAt: null });
          } catch (cleanupError) {
            console.error(`No se pudo cerrar el permiso temporal de borrado del calendario ${calendarId}.`, cleanupError);
          }
        }
        const errorMessage = error?.code === "permission-denied"
          ? `Firestore no autorizó el paso «${deletionStep}». Comprueba que las reglas actuales estén desplegadas y que tu cuenta tenga los permisos necesarios.`
          : friendlyErrorMessage(error, "No se pudo completar la acción sobre el calendario. Comprueba tu conexión y tus permisos.");
        showError(`${errorMessage} Paso: ${deletionStep}.`);
      } finally {
        state.deletingCalendarIds.delete(calendarId);
        if (triggerButton?.isConnected) triggerButton.disabled = false;
      }
    }

    function backToCalendars() {
      unsubscribeCalendar();
      state.selectedCalendarId = "";
      state.calendar = null;
      $("#calendar-view").classList.add("hidden");
      $("#dashboard").classList.remove("hidden");
    }

    function returnToHome() {
      if (actionDialogResolve) finishActionDialog(false);
      document.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());
      if (state.selectedCalendarId) backToCalendars();
      $("#calendar-view").classList.add("hidden");
      $("#dashboard").classList.toggle("hidden", !state.user);
      $("#auth-view").classList.toggle("hidden", Boolean(state.user));
      clearError();
    }

    async function onSignedIn(user) {
      if (state.user && state.user.uid !== user.uid) {
        state.linkRequestUnsubscribe?.();
        state.linkRequestUnsubscribe = null;
        state.googleCalendarSessionGeneration += 1;
        state.googleCalendarAccessToken = "";
        state.googleCalendarAccessTokenExpiresAt = 0;
        state.googleCalendarError = "";
        state.googleCalendarRoundUnsubscribers.forEach(unsubscribe => unsubscribe());
        state.googleCalendarRoundUnsubscribers = [];
        state.googleCalendarSubscriptionKey = "";
      }
      state.user = user;
      clearError();
      clearAuthError();
      $("#account-deletion-view").classList.add("hidden");
      $("#auth-view").classList.add("hidden");
      $("#dashboard").classList.remove("hidden");
      $("#user-tools").classList.remove("hidden");
      updateUserTools(user);
      try {
        const profileSnapshot = await getDoc(userDocument(user));
        const deletionRequestedAt = profileSnapshot.data()?.deletionRequestedAt;
        if (deletionRequestedAt?.toDate) {
          const deletionDeadline = deletionRequestedAt.toDate().getTime() + 24 * 60 * 60 * 1000;
          const canReactivate = Date.now() < deletionDeadline;
          unsubscribeCalendar();
          state.linkRequestUnsubscribe?.();
          state.linkRequestUnsubscribe = null;
          state.userSettingsUnsubscribe?.();
          state.userNotificationsUnsubscribe?.();
          state.pushMessageUnsubscribe?.();
          state.userSettingsUnsubscribe = null;
          state.userNotificationsUnsubscribe = null;
          state.pushMessageUnsubscribe = null;
          state.googleCalendarRoundUnsubscribers.forEach(unsubscribe => unsubscribe());
          state.googleCalendarRoundUnsubscribers = [];
          state.googleCalendarSubscriptionKey = "";
          state.googleCalendarSessionGeneration += 1;
          state.googleCalendarAccessToken = "";
          state.googleCalendarAccessTokenExpiresAt = 0;
          state.googleCalendarError = "";
          if (state.googleCalendarSyncTimer) window.clearTimeout(state.googleCalendarSyncTimer);
          state.googleCalendarSyncTimer = null;
          $("#account-deletion-email").textContent = user.email || "";
          $("#account-deletion-message").textContent = canReactivate
            ? `Tu cuenta está desactivada. Puedes reabrirla hasta ${new Date(deletionDeadline).toLocaleString()}. Después de ese momento, se eliminará permanentemente.`
            : "El plazo de 24 horas ha terminado. La eliminación permanente está pendiente y ya no se puede reabrir la cuenta.";
          $("#account-reactivation-error").textContent = "";
          $("#reactivate-account-button").disabled = false;
          $("#reactivate-account-button").classList.toggle("hidden", !canReactivate);
          $("#dashboard").classList.add("hidden");
          $("#user-tools").classList.add("hidden");
          $("#calendar-view").classList.add("hidden");
          $("#account-deletion-view").classList.remove("hidden");
          return;
        }
      } catch (error) {
        console.error("No se pudo comprobar el estado de eliminación de la cuenta.", error);
        showError(friendlyErrorMessage(error, "No se pudo comprobar el estado de tu cuenta."));
      }
      let profileLoaded = true;
      try {
        await subscribeUserProfile(user);
      } catch (error) {
        profileLoaded = false;
        console.error("No se pudieron cargar las preferencias del usuario.", error);
        showError(error?.code === "permission-denied"
          ? "Firestore rechazó el acceso al perfil. Comprueba que las reglas estén desplegadas en configurador-rol; se intentará cargar tus calendarios igualmente."
          : "No se pudieron cargar las preferencias de la cuenta. Se intentarán cargar tus calendarios igualmente.");
      }
      try {
        await loadCalendars();
        if (profileLoaded) await syncGoogleCalendarOnOpen();
      } catch (error) {
        console.error("No se pudieron cargar los calendarios del usuario.", error);
        showError(error?.code === "permission-denied"
          ? "Firestore rechazó el acceso a tus calendarios. Comprueba que sigues siendo miembro y que las reglas están desplegadas en configurador-rol."
          : friendlyErrorMessage(error, "No se pudieron cargar tus calendarios. Comprueba tu conexión y vuelve a intentarlo."));
      }
    }

    $("#sign-out-button").addEventListener("click", () => signOut(auth).catch(error => {
      console.error("No se pudo cerrar sesión.", error);
      showError(friendlyErrorMessage(error, "No se pudo cerrar sesión. Vuelve a intentarlo."));
    }));
    $("#email-auth-form").addEventListener("submit", signInWithEmail);
    $("#toggle-auth-mode").addEventListener("click", () => {
      state.authMode = state.authMode === "signin" ? "signup" : "signin";
      renderAuthMode();
    });
    $("#reset-password-button").addEventListener("click", resetPassword);
    $("#profile-button").addEventListener("click", () => {
      const user = auth.currentUser;
      if (!user) return;
      $("#profile-email").value = user.email || "";
      $("#delete-account-email").textContent = user.email || "";
      $("#profile-name").value = user.displayName || "";
      $("#profile-error").textContent = "";
      $("#profile-success").textContent = "";
      $("#password-form").reset();
      $("#password-error").textContent = "";
      $("#password-success").textContent = "";
      notificationSettingsDirty = false;
      $("#current-password-field").classList.toggle("hidden",
        !user.providerData.some(providerInfo => providerInfo.providerId === "password"));
      $("#delete-account-password-field").classList.toggle("hidden",
        !user.providerData.some(providerInfo => providerInfo.providerId === "password"));
      $("#delete-account-password").value = "";
      $("#delete-account-error").textContent = "";
      renderNotificationSettings();
      renderUserNotifications();
      $("#profile-dialog").showModal();
    });
    $("#notifications-button").addEventListener("click", () => $("#profile-button").click());
    $("#profile-form").addEventListener("submit", saveProfile);
    $("#delete-account-button").addEventListener("click", deleteOwnAccount);
    $("#reactivate-account-button").addEventListener("click", async () => {
      const user = auth.currentUser;
      if (!user) return;
      const button = $("#reactivate-account-button");
      button.disabled = true;
      $("#account-reactivation-error").textContent = "";
      try {
        await updateDoc(userDocument(user), { deletionRequestedAt: null });
        await onSignedIn(user);
      } catch (error) {
        console.error("No se pudo reactivar la cuenta.", error);
        $("#account-reactivation-error").textContent = friendlyErrorMessage(
          error,
          "No se pudo reactivar la cuenta. Puede que hayan pasado las 24 horas; vuelve a iniciar sesión para comprobarlo."
        );
        button.disabled = false;
      }
    });
    $("#account-deletion-sign-out").addEventListener("click", () => signOut(auth).catch(error => {
      console.error("No se pudo cerrar sesión desde la vista de cuenta desactivada.", error);
      $("#account-reactivation-error").textContent = friendlyErrorMessage(error, "No se pudo cerrar sesión.");
    }));
    $("#password-form").addEventListener("submit", changePassword);
    $("#notification-settings-form").addEventListener("submit", saveNotificationSettings);
    $("#notification-settings-form").addEventListener("change", () => {
      notificationSettingsDirty = true;
    });
    $("#google-calendar-connect").addEventListener("click", () => startGoogleCalendarAuthorization());
    $("#user-notifications").addEventListener("click", event => {
      const button = event.target.closest(".mark-notification-read");
      if (button) markNotificationRead(button.dataset.id);
    });
    $("#calendar-chat-form").addEventListener("submit", sendCalendarChatMessage);
    $("#calendar-attachment-form").addEventListener("submit", uploadCalendarAttachment);
    $("#calendar-attachments").addEventListener("click", event => {
      const button = event.target.closest(".delete-attachment");
      if (button) removeCalendarAttachment(button.dataset.id);
    });
    $("#chat-recipient").addEventListener("change", renderCalendarChat);
    $("#calendar-chat-section").addEventListener("click", handleChatMessageAction);
    $("#create-calendar-button").addEventListener("click", () => {
      $("#calendar-error").textContent = "";
      $("#calendar-form").reset();
      const today = dateKey(new Date());
      $("#new-once-date").value = today;
      $("#custom-first-date").value = today;
      $("#new-event-name").required = false;
      $("#custom-event-name-field").classList.add("hidden");
      $("#custom-period-field").classList.add("hidden");
      $("#once-date-field").classList.add("hidden");
      $("#recurrence-cycle-field").classList.toggle("hidden", $("#new-recurrence").value === "once" || $("#new-recurrence").value === "custom");
      $("#custom-cycle-enabled").checked = false;
      updateRecurrenceCycleFields();
      $("#calendar-dialog").showModal();
    });
    $("#new-event-type").addEventListener("change", () => {
      const required = $("#new-event-type").value === "custom";
      $("#new-event-name").required = required;
      $("#custom-event-name-field").classList.toggle("hidden", !required);
    });
    $("#new-recurrence").addEventListener("change", () => {
      const recurrence = $("#new-recurrence").value;
      $("#once-date-field").classList.toggle("hidden", recurrence !== "once");
      $("#custom-period-field").classList.toggle("hidden", recurrence !== "custom");
      $("#recurrence-cycle-field").classList.toggle("hidden", recurrence === "once" || recurrence === "custom");
      $("#custom-cycle-enabled").checked = false;
      updateRecurrenceCycleFields();
      updateCustomModeFields();
    });
    $("#custom-cycle-enabled").addEventListener("change", updateRecurrenceCycleFields);
    function updateRecurrenceCycleFields() {
      const recurrence = $("#new-recurrence").value;
      const enabled = $("#custom-cycle-enabled").checked;
      $("#monthly-cycle-anchor-field").classList.toggle("hidden", recurrence !== "monthly" || !enabled);
      $("#weekly-cycle-anchor-field").classList.toggle("hidden", recurrence !== "weekly" || !enabled);
    }
    $("#custom-mode").addEventListener("change", updateCustomModeFields);
    function updateCustomModeFields() {
      const mode = $("#custom-mode").value;
      $("#custom-dates-field").classList.toggle("hidden", mode !== "dates");
      $("#custom-interval-field").classList.toggle("hidden", mode === "dates");
      $("#custom-count-field").classList.toggle("hidden", mode === "dates");
    }
    $("#calendar-form").addEventListener("submit", createCalendar);
    $("#action-form").addEventListener("submit", event => {
      event.preventDefault();
      finishActionDialog($("#action-input-field").classList.contains("hidden") ? true : $("#action-input").value);
    });
    $("#action-cancel").addEventListener("click", () => finishActionDialog(null));
    $("#action-dialog").addEventListener("cancel", event => {
      event.preventDefault();
      finishActionDialog(null);
    });
    $("#round-form").addEventListener("submit", createRound);
    $("#create-round").addEventListener("click", openRoundCreation);
    $("#round-picker").addEventListener("change", () => selectRound($("#round-picker").value));
    $("#previous-round").addEventListener("click", () => {
      const index = state.rounds.findIndex(round => round.roundId === state.round?.roundId);
      if (index > 0) selectRound(state.rounds[index - 1].roundId);
    });
    $("#next-round").addEventListener("click", () => {
      const index = state.rounds.findIndex(round => round.roundId === state.round?.roundId);
      if (index >= 0 && index < state.rounds.length - 1) selectRound(state.rounds[index + 1].roundId);
      else if (canManage() && state.calendar?.recurrence !== "once" && state.calendar?.recurrence !== "custom") openRoundCreation();
    });
    $("#availability-form").addEventListener("submit", saveAvailability);
    $("#save-day-note").addEventListener("click", saveDayNote);
    $("#day-notes-list").addEventListener("click", event => {
      const button = event.target.closest(".delete-day-note");
      if (button) deleteDayNote(button.dataset.id);
    });
    $("#finish-round").addEventListener("click", completeRound);
    $("#close-round").addEventListener("click", closeRound);
    $("#reopen-round").addEventListener("click", reopenRoundDirectly);
    $("#request-reopen").addEventListener("click", requestReopen);
    $("#confirm-selection").addEventListener("click", confirmSelection);
    $("#delete-availability").addEventListener("click", deleteAvailability);
    $("#back-to-calendars").addEventListener("click", backToCalendars);
    $("#manage-calendar-button").addEventListener("click", async () => {
      $("#manage-calendar-name").value = state.calendar.name || "";
      $("#manage-final-date-count").value = Number(state.calendar.finalDateCount || 1);
      const currentDeadline = state.round?.deadlineAt?.toDate?.();
      $("#round-deadline-edit").value = currentDeadline ? currentDeadline.toISOString().slice(0, 16) : "";
      $("#round-deadline-edit").disabled = !state.round || state.round.status === "closed";
      $("#previous-days").value = state.calendar.previousDays || 0;
      $("#next-days").value = state.calendar.nextDays || 0;
      $("#link-enabled").checked = state.calendar.linkEnabled === true;
      $("#share-link").value = `${location.origin}${location.pathname}?calendar=${encodeURIComponent(state.selectedCalendarId)}`;
      $("#qr-code").replaceChildren();
      $("#qr-message").textContent = "";
      state.extraDates = Array.isArray(state.calendar.extraDates) ? [...state.calendar.extraDates] : [];
      renderExtraDates();
      await ensureRoundDatePolicy(state.round);
      $("#past-date-unlock").value = "";
      renderPastDateUnlocks();
      await renderManagementLists();
      $("#manage-dialog").showModal();
    });
    $("#invite-members-button").addEventListener("click", () => {
      $("#invite-error").textContent = "";
      $("#invite-form").reset();
      $("#invite-role-field").classList.toggle("hidden", !canManage());
      refreshInviteShareControls();
      $("#invite-qr-code").replaceChildren();
      if (state.calendar?.linkEnabled === true) $("#invite-qr-message").textContent = "";
      $("#invite-dialog").showModal();
    });
    $("#manage-settings-form").addEventListener("submit", saveSettings);
    $("#link-enabled").addEventListener("change", updateLinkEnabled);
    $("#past-date-unlock").addEventListener("change", () => {
      const date = $("#past-date-unlock").value;
      $("#unlock-past-date").disabled = !date
        || date >= dateKey(new Date())
        || !state.round?.dateVotingExpiresAt?.[date];
    });
    $("#unlock-past-date").addEventListener("click", () =>
      updatePastDateUnlock($("#past-date-unlock").value, true)
    );
    $("#invite-form").addEventListener("submit", sendInvitation);
    $("#add-extra-date").addEventListener("click", () => {
      const value = $("#extra-date").value;
      if (!value) return;
      const month = utcMonthStart();
      const prev = monthId(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() - 1, 1)));
      const next = monthId(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1)));
      if (!value.startsWith(`${prev}-`) && !value.startsWith(`${next}-`)) {
        $("#manage-error").textContent = "Solo puedes añadir días sueltos del mes anterior o del siguiente.";
        return;
      }
      if (!state.extraDates.includes(value)) state.extraDates.push(value);
      state.extraDates.sort();
      $("#manage-error").textContent = "";
      renderExtraDates();
    });
    $("#copy-link").addEventListener("click", async () => {
      if (!state.calendar?.linkEnabled) {
        $("#manage-error").textContent = "Activa las solicitudes por enlace; se habilitan al instante.";
        return;
      }
      try {
        await navigator.clipboard.writeText($("#share-link").value);
        $("#copy-link").textContent = "Copiado";
        window.setTimeout(() => { $("#copy-link").textContent = "Copiar"; }, 1600);
      } catch (error) {
        console.error("No se pudo copiar el enlace.", error);
        $("#manage-error").textContent = "No se pudo copiar. Selecciona y copia el enlace manualmente.";
      }
    });
    $("#invite-copy-link").addEventListener("click", async () => {
      if (!state.calendar?.linkEnabled) {
        $("#invite-qr-message").textContent = "El enlace aún no está habilitado.";
        return;
      }
      try {
        const shareUrl = $("#invite-share-link").value;
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(shareUrl);
        } else {
          $("#invite-share-link").select();
          if (!document.execCommand("copy")) throw new Error("El navegador no permitió copiar.");
        }
        $("#invite-copy-link").textContent = "Copiado";
        window.setTimeout(() => { $("#invite-copy-link").textContent = "Copiar enlace"; }, 1600);
      } catch (error) {
        console.error("No se pudo copiar el enlace de invitación.", error);
        $("#invite-qr-message").textContent = "No se pudo copiar. Selecciona y copia el enlace manualmente.";
      }
    });
    $("#generate-qr").addEventListener("click", generateCalendarQr);
    $("#invite-generate-qr").addEventListener("click", generateInviteQr);
    $("#clear-qr").addEventListener("click", () => {
      $("#qr-code").replaceChildren();
      $("#qr-message").textContent = "";
    });
    $("#invite-clear-qr").addEventListener("click", () => {
      $("#invite-qr-code").replaceChildren();
      $("#invite-qr-message").textContent = "";
    });
    document.querySelectorAll(".home-navigation").forEach(button =>
      button.addEventListener("click", returnToHome)
    );
    $("#delete-calendar-button").addEventListener("click", event => deleteCalendar(
      state.selectedCalendarId,
      false,
      event.currentTarget
    ));
    document.querySelectorAll(".close-dialog").forEach(button => button.addEventListener("click", () => button.closest("dialog").close()));
    window.setInterval(() => {
      if (state.selectedCalendarId) {
        closeExpiredRound();
        scheduleCalendarDraw();
      }
    }, 15000);

    onAuthStateChanged(auth, async user => {
      if (user) {
        try {
          await onSignedIn(user);
        } catch (error) {
          console.error("No se pudo actualizar la vista tras cambiar la sesión.", error);
          showAuthError(error, "No se pudieron cargar tus datos. Recarga la página y vuelve a intentarlo.");
        }
        return;
      }
      unsubscribeCalendar();
      state.linkRequestUnsubscribe?.();
      state.linkRequestUnsubscribe = null;
      state.googleCalendarRoundUnsubscribers.forEach(unsubscribe => unsubscribe());
      state.googleCalendarRoundUnsubscribers = [];
      state.googleCalendarSubscriptionKey = "";
      state.googleCalendarSessionGeneration += 1;
      if (state.googleCalendarSyncTimer) window.clearTimeout(state.googleCalendarSyncTimer);
      state.googleCalendarSyncTimer = null;
      state.userSettingsUnsubscribe?.();
      state.userNotificationsUnsubscribe?.();
      state.pushMessageUnsubscribe?.();
      state.userSettingsUnsubscribe = null;
      state.userNotificationsUnsubscribe = null;
      state.pushMessageUnsubscribe = null;
      state.userSettings = {};
      state.userNotifications = [];
      state.googleCalendarAccessToken = "";
      state.googleCalendarAccessTokenExpiresAt = 0;
      state.googleCalendarError = "";
      state.user = null;
      state.calendars = [];
      state.selectedCalendarId = "";
      $("#user-tools").classList.add("hidden");
      $("#account-deletion-view").classList.add("hidden");
      $("#profile-dialog").close();
      $("#auth-email").value = "";
      $("#auth-password").value = "";
      $("#calendar-view").classList.add("hidden");
      $("#dashboard").classList.add("hidden");
      $("#auth-view").classList.remove("hidden");
    }, error => {
      console.error("No se pudo comprobar el estado de autenticación.", error);
      showAuthError(error, "No se pudo comprobar tu sesión. Recarga la página y vuelve a intentarlo.");
    });
