#!/usr/bin/env python3
"""Send monthly availability reminders and results through SMTP."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import smtplib
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from email.message import EmailMessage
from typing import Any


API_ROOT = "https://firestore.googleapis.com/v1"
FIRESTORE_SCOPE = "https://www.googleapis.com/auth/datastore"
FIREBASE_MESSAGING_SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
GOOGLE_CLOUD_SCOPE = "https://www.googleapis.com/auth/cloud-platform"


def required_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"Falta la variable o secreto {name}.")
    return value


def get_access_token() -> str:
    try:
        from google.auth.transport.requests import Request
        from google.oauth2 import service_account
    except ImportError as error:
        raise RuntimeError(
            "Falta google-auth. Instálalo con: python -m pip install google-auth"
        ) from error

    raw_credentials = required_env("FIRESTORE_SERVICE_ACCOUNT_JSON")
    try:
        info = json.loads(raw_credentials)
    except json.JSONDecodeError as error:
        raise RuntimeError("FIRESTORE_SERVICE_ACCOUNT_JSON no contiene JSON válido.") from error

    credentials = service_account.Credentials.from_service_account_info(
        info, scopes=[FIRESTORE_SCOPE, FIREBASE_MESSAGING_SCOPE, GOOGLE_CLOUD_SCOPE]
    )
    credentials.refresh(Request())
    if not credentials.token:
        raise RuntimeError("Google no devolvió un token de acceso para Firestore.")
    return credentials.token


def firestore_request(
    url: str,
    token: str,
    body: dict[str, Any] | None = None,
    method: str | None = None,
) -> Any:
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            response_body = response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        details = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(
            f"Firestore devolvió HTTP {error.code}: {details[:1000]}"
        ) from error
    except urllib.error.URLError as error:
        raise RuntimeError(f"No se pudo conectar con Firestore: {error.reason}") from error
    return json.loads(response_body) if response_body else None


def decode_value(value: dict[str, Any]) -> Any:
    for key in ("stringValue", "booleanValue", "integerValue", "doubleValue"):
        if key in value:
            raw = value[key]
            return int(raw) if key == "integerValue" else raw
    if "nullValue" in value:
        return None
    if "timestampValue" in value:
        return value["timestampValue"]
    if "arrayValue" in value:
        return [decode_value(item) for item in value["arrayValue"].get("values", [])]
    if "mapValue" in value:
        return decode_fields(value["mapValue"].get("fields", {}))
    return None


def decode_fields(fields: dict[str, Any]) -> dict[str, Any]:
    return {key: decode_value(value) for key, value in fields.items()}


def document_data(document: dict[str, Any]) -> dict[str, Any]:
    data = decode_fields(document.get("fields", {}))
    data["id"] = document.get("name", "").rsplit("/", 1)[-1]
    data["_updateTime"] = document.get("updateTime")
    return data


def project_documents_url(project_id: str, collection: str) -> str:
    encoded_project = urllib.parse.quote(project_id, safe="")
    encoded_collection = urllib.parse.quote(collection, safe="/")
    return (
        f"{API_ROOT}/projects/{encoded_project}/databases/(default)/documents/"
        f"{encoded_collection}"
    )


def list_documents(project_id: str, collection: str, token: str) -> list[dict[str, Any]]:
    documents: list[dict[str, Any]] = []
    page_token = ""
    while True:
        query = {"pageSize": "1000"}
        if page_token:
            query["pageToken"] = page_token
        url = f"{project_documents_url(project_id, collection)}?{urllib.parse.urlencode(query)}"
        response = firestore_request(url, token)
        if not isinstance(response, dict):
            raise RuntimeError(f"Respuesta inválida al leer la colección {collection}.")
        documents.extend(document_data(item) for item in response.get("documents", []))
        page_token = response.get("nextPageToken", "")
        if not page_token:
            return documents


def list_collection_ids(project_id: str, token: str, document_path: str) -> list[str]:
    collection_ids: list[str] = []
    page_token = ""
    while True:
        body: dict[str, Any] = {"pageSize": 1000}
        if page_token:
            body["pageToken"] = page_token
        url = f"{project_documents_url(project_id, document_path)}:listCollectionIds"
        response = firestore_request(url, token, body, method="POST")
        if not isinstance(response, dict):
            raise RuntimeError(f"Respuesta invÃ¡lida al leer subcolecciones de {document_path}.")
        collection_ids.extend(response.get("collectionIds", []))
        page_token = response.get("nextPageToken", "")
        if not page_token:
            return collection_ids


def delete_document_tree(project_id: str, token: str, document_path: str) -> None:
    try:
        collection_ids = list_collection_ids(project_id, token, document_path)
    except RuntimeError as error:
        if "Firestore devolvió HTTP 404" in str(error):
            return
        raise
    for collection_id in collection_ids:
        collection_path = f"{document_path}/{collection_id}"
        for child in list_documents(project_id, collection_path, token):
            delete_document_tree(project_id, token, f"{collection_path}/{child['id']}")
    delete_document(project_id, token, document_path)


def delete_auth_user(project_id: str, token: str, user_uid: str) -> None:
    encoded_project = urllib.parse.quote(project_id, safe="")
    url = f"https://identitytoolkit.googleapis.com/v1/projects/{encoded_project}/accounts:delete"
    request = urllib.request.Request(
        url,
        data=json.dumps({"localId": user_uid}).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            response.read()
    except urllib.error.HTTPError as error:
        details = error.read().decode("utf-8", errors="replace")
        if error.code == 400 and "USER_NOT_FOUND" in details:
            return
        raise RuntimeError(
            f"Firebase Authentication devolviÃ³ HTTP {error.code}: {details[:1000]}"
        ) from error
    except urllib.error.URLError as error:
        raise RuntimeError(
            f"No se pudo conectar con Firebase Authentication: {error.reason}"
        ) from error


def get_document(project_id: str, token: str, document_path: str) -> dict[str, Any] | None:
    try:
        response = firestore_request(project_documents_url(project_id, document_path), token)
    except RuntimeError as error:
        if "Firestore devolvió HTTP 404" in str(error):
            return None
        raise
    if not isinstance(response, dict):
        raise RuntimeError(f"Respuesta inválida al leer el documento {document_path}.")
    return document_data(response)


def month_bounds(month: str) -> tuple[str, str, int, int]:
    try:
        year, month_number = (int(part) for part in month.split("-"))
        start = date(year, month_number, 1)
    except (ValueError, TypeError) as error:
        raise RuntimeError(f"Mes no válido: {month!r}. Usa el formato YYYY-MM.") from error
    if month_number == 12:
        following = date(year + 1, 1, 1)
    else:
        following = date(year, month_number + 1, 1)
    return start.isoformat(), following.isoformat(), year, month_number


def run_collection_query(
    project_id: str,
    token: str,
    parent_path: str,
    collection_id: str,
    where_clause: dict[str, Any],
) -> list[dict[str, Any]]:
    parent_url = project_documents_url(project_id, parent_path)
    url = f"{parent_url}:runQuery"
    body = {
        "structuredQuery": {
            "from": [{"collectionId": collection_id}],
            "where": where_clause,
        }
    }
    response = firestore_request(url, token, body)
    if not isinstance(response, list):
        raise RuntimeError(f"Respuesta inválida al consultar {collection_id}.")
    return [
        document_data(item["document"])
        for item in response
        if isinstance(item, dict) and isinstance(item.get("document"), dict)
    ]


def query_month_availability(
    project_id: str, token: str, month: str, calendar: dict[str, Any]
) -> list[dict[str, Any]]:
    first, following, _, _ = month_bounds(month)
    start = date.fromisoformat(first) - timedelta(
        days=int(calendar.get("previousDays") or 0)
    )
    end = date.fromisoformat(following) + timedelta(
        days=int(calendar.get("nextDays") or 0)
    )
    explicit_dates = calendar.get("extraDates", [])
    allowed_extra_months = adjacent_months(month)
    if isinstance(explicit_dates, list):
        for value in explicit_dates:
            if str(value)[:7] not in allowed_extra_months:
                continue
            try:
                extra = date.fromisoformat(str(value))
            except ValueError:
                continue
            start = min(start, extra)
            end = max(end, extra + timedelta(days=1))
    return run_collection_query(
        project_id,
        token,
        f"calendars/{calendar['id']}",
        "availability",
        {
            "compositeFilter": {
                "op": "AND",
                "filters": [
                    {
                        "fieldFilter": {
                            "field": {"fieldPath": "date"},
                            "op": "GREATER_THAN_OR_EQUAL",
                            "value": {"stringValue": start.isoformat()},
                        }
                    },
                    {
                        "fieldFilter": {
                            "field": {"fieldPath": "date"},
                            "op": "LESS_THAN",
                            "value": {"stringValue": end.isoformat()},
                        }
                    },
                ],
            }
        },
    )


def query_month_participation(
    project_id: str, token: str, calendar_id: str, month: str
) -> list[dict[str, Any]]:
    return run_collection_query(
        project_id,
        token,
        f"calendars/{calendar_id}",
        "participation",
        {
            "fieldFilter": {
                "field": {"fieldPath": "month"},
                "op": "EQUAL",
                "value": {"stringValue": month},
            }
        },
    )


def query_round_documents(
    project_id: str, token: str, calendar_id: str, round_id: str, collection_id: str
) -> list[dict[str, Any]]:
    return run_collection_query(
        project_id,
        token,
        f"calendars/{calendar_id}",
        collection_id,
        {
            "fieldFilter": {
                "field": {"fieldPath": "roundId"},
                "op": "EQUAL",
                "value": {"stringValue": round_id},
            }
        },
    )


def encode_value(value: Any) -> dict[str, Any]:
    if value is None:
        return {"nullValue": None}
    if isinstance(value, bool):
        return {"booleanValue": value}
    if isinstance(value, int):
        return {"integerValue": str(value)}
    if isinstance(value, float):
        return {"doubleValue": value}
    if isinstance(value, datetime):
        return {"timestampValue": value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")}
    if isinstance(value, list):
        return {"arrayValue": {"values": [encode_value(item) for item in value]}}
    if isinstance(value, dict):
        return {"mapValue": {"fields": {key: encode_value(item) for key, item in value.items()}}}
    return {"stringValue": str(value)}


def patch_document(
    project_id: str,
    token: str,
    document_path: str,
    fields: dict[str, Any],
    current_update_time: str | None = None,
) -> None:
    url = project_documents_url(project_id, document_path)
    query_items = [("updateMask.fieldPaths", key) for key in fields]
    if current_update_time:
        query_items.append(("currentDocument.updateTime", current_update_time))
    url = f"{url}?{urllib.parse.urlencode(query_items)}"
    firestore_request(
        url,
        token,
        {"fields": {key: encode_value(value) for key, value in fields.items()}},
        method="PATCH",
    )


def delete_document(project_id: str, token: str, document_path: str) -> None:
    try:
        firestore_request(
            project_documents_url(project_id, document_path),
            token,
            method="DELETE",
        )
    except RuntimeError as error:
        if "Firestore devolviÃ³ HTTP 404" in str(error):
            return
        raise


def deletion_is_due(value: Any, now: datetime | None = None) -> bool:
    requested_at = parse_timestamp(value)
    if not requested_at:
        return False
    current_time = now or datetime.now(timezone.utc)
    return current_time.astimezone(timezone.utc) >= requested_at + timedelta(hours=24)


def document_resource_name(project_id: str, document_path: str) -> str:
    return f"projects/{project_id}/databases/(default)/documents/{document_path}"


def remove_calendar_member(
    project_id: str,
    token: str,
    calendar: dict[str, Any],
    user_uid: str,
) -> None:
    calendar_id = str(calendar["id"])
    fresh_calendar = get_document(project_id, token, f"calendars/{calendar_id}")
    if not fresh_calendar:
        return
    member_path = f"calendars/{calendar_id}/members/{user_uid}"
    if not get_document(project_id, token, member_path):
        return
    member_count = fresh_calendar.get("memberCount")
    if not isinstance(member_count, int):
        delete_document(project_id, token, member_path)
        return
    update_time = fresh_calendar.get("_updateTime")
    if not update_time:
        raise RuntimeError(f"No hay updateTime para el calendario {calendar_id}.")
    calendar_name = document_resource_name(project_id, f"calendars/{calendar_id}")
    firestore_request(
        f"{API_ROOT}/projects/{urllib.parse.quote(project_id, safe='')}/databases/(default)/documents:commit",
        token,
        {
            "writes": [
                {"delete": document_resource_name(project_id, member_path)},
                {
                    "update": {
                        "name": calendar_name,
                        "fields": {"memberCount": encode_value(max(1, member_count - 1))},
                    },
                    "updateMask": {"fieldPaths": ["memberCount"]},
                    "currentDocument": {"updateTime": update_time},
                },
            ]
        },
        method="POST",
    )


def delete_owned_calendar(
    project_id: str,
    token: str,
    calendar: dict[str, Any],
    deleting_uid: str,
) -> None:
    calendar_id = str(calendar["id"])
    members = list_documents(project_id, f"calendars/{calendar_id}/members", token)
    now = datetime.now(timezone.utc)
    for member in members:
        recipient_uid = str(member.get("uid") or member.get("id") or "")
        if not recipient_uid or recipient_uid == deleting_uid:
            continue
        patch_document(
            project_id,
            token,
            f"users/{recipient_uid}/notifications/calendar-deleted-{calendar_id}",
            {
                "type": "calendarDeleted",
                "title": "Calendario eliminado",
                "body": f"El calendario Â«{calendar.get('name', 'Calendario')}Â» fue eliminado por un administrador.",
                "calendarId": calendar_id,
                "createdAt": now,
            },
        )
    delete_document_tree(project_id, token, f"calendars/{calendar_id}")


def delete_expired_account(
    project_id: str,
    token: str,
    user: dict[str, Any],
    calendars: list[dict[str, Any]],
) -> None:
    user_uid = str(user["id"])
    email = str(user.get("email") or "").strip().lower()
    delete_auth_user(project_id, token, user_uid)
    personal_collections = (
        "availability", "participation", "votes", "selectionHistory", "roundRequests",
        "provisionalAvailability", "dayNotes", "attachments", "chat", "directMessages",
    )
    for calendar in calendars:
        calendar_id = str(calendar["id"])
        if calendar.get("ownerUid") == user_uid:
            delete_owned_calendar(project_id, token, calendar, user_uid)
            continue

        members = list_documents(project_id, f"calendars/{calendar_id}/members", token)
        is_member = any(
            item.get("uid") == user_uid or item.get("id") == user_uid
            for item in members
        )
        for invitation in list_documents(project_id, f"calendars/{calendar_id}/invitations", token):
            if invitation.get("invitedBy") == user_uid or str(invitation.get("email") or "").lower() == email:
                delete_document(
                    project_id,
                    token,
                    f"calendars/{calendar_id}/invitations/{invitation['id']}",
                )
        for access_request in list_documents(
            project_id, f"calendars/{calendar_id}/accessRequests", token
        ):
            if access_request.get("uid") == user_uid:
                delete_document(
                    project_id,
                    token,
                    f"calendars/{calendar_id}/accessRequests/{access_request['id']}",
                )

        for collection_name in personal_collections:
            collection_path = f"calendars/{calendar_id}/{collection_name}"
            for item in list_documents(project_id, collection_path, token):
                item_path = f"{collection_path}/{item['id']}"
                if collection_name == "selectionHistory":
                    yes_votes = item.get("yesVotes", [])
                    no_votes = item.get("noVotes", [])
                    yes_votes = yes_votes if isinstance(yes_votes, list) else []
                    no_votes = no_votes if isinstance(no_votes, list) else []
                    if item.get("moderatorUid") == user_uid:
                        if item.get("status") == "pending" and item.get("roundId"):
                            round_path = f"calendars/{calendar_id}/rounds/{item['roundId']}"
                            round_data = get_document(project_id, token, round_path)
                            if round_data and round_data.get("pendingProposalId") == item["id"]:
                                patch_document(project_id, token, round_path, {"pendingProposalId": None})
                        delete_document(project_id, token, item_path)
                    elif user_uid in yes_votes or user_uid in no_votes:
                        patch_document(project_id, token, item_path, {
                            "yesVotes": [uid for uid in yes_votes if uid != user_uid],
                            "noVotes": [uid for uid in no_votes if uid != user_uid],
                        }, current_update_time=item.get("_updateTime"))
                    continue
                participants = item.get("participants", [])
                own_data = any(
                    item.get(field) == user_uid
                    for field in (
                        "playerId", "uid", "senderUid", "recipientUid", "authorUid",
                        "uploaderUid", "moderatorUid", "invitedBy",
                    )
                ) or (isinstance(participants, list) and user_uid in participants)
                if own_data:
                    delete_document(project_id, token, item_path)

        if is_member:
            remove_calendar_member(project_id, token, calendar, user_uid)

    delete_document_tree(project_id, token, f"users/{user_uid}")


def delete_expired_accounts(project_id: str, token: str) -> int:
    users = list_documents(project_id, "users", token)
    calendars = list_documents(project_id, "calendars", token)
    now = datetime.now(timezone.utc)
    deleted = 0
    for user in users:
        if not deletion_is_due(user.get("deletionRequestedAt"), now):
            continue
        delete_expired_account(project_id, token, user, calendars)
        deleted += 1
        print(f"Cuenta eliminada tras el plazo de 24 horas: {user['id']}.")
    return deleted


def current_month() -> str:
    return datetime.now(timezone.utc).date().strftime("%Y-%m")


def previous_month(month: str) -> str:
    _, _, year, month_number = month_bounds(month)
    if month_number == 1:
        year -= 1
        month_number = 12
    else:
        month_number -= 1
    return f"{year:04d}-{month_number:02d}"


def next_month(month: str) -> str:
    _, _, year, month_number = month_bounds(month)
    if month_number == 12:
        year += 1
        month_number = 1
    else:
        month_number += 1
    return f"{year:04d}-{month_number:02d}"


def adjacent_months(month: str) -> set[str]:
    return {previous_month(month), next_month(month)}


def monthly_cycle_spec(calendar: dict[str, Any], today: date) -> tuple[str, str, str, datetime]:
    cycle_day = max(1, min(31, int(calendar.get("monthlyCycleDay") or 1)))
    year, month = today.year, today.month

    def start_for(year_value: int, month_value: int) -> date:
        if month_value < 1:
            year_value -= 1
            month_value = 12
        elif month_value > 12:
            year_value += 1
            month_value = 1
        last_day = (date(year_value + (1 if month_value == 12 else 0),
                         1 if month_value == 12 else month_value + 1,
                         1) - timedelta(days=1)).day
        return date(year_value, month_value, min(cycle_day, last_day))

    month_start = start_for(year, month)
    if today < month_start:
        month_start = start_for(year, month - 1)
    if month == 12:
        next_year, next_month = year + 1, 1
    else:
        next_year, next_month = year, month + 1
    next_start = start_for(next_year, next_month)
    cycle_month_key = f"{month_start.year:04d}-{month_start.month:02d}"
    month_end = next_start - timedelta(days=1)
    month_end += timedelta(days=max(0, int(calendar.get("nextDays") or 0)))
    month_start -= timedelta(days=max(0, int(calendar.get("previousDays") or 0)))
    round_id = f"monthly_{cycle_month_key}"
    deadline = datetime.combine(month_end - timedelta(days=5), datetime.min.time()).replace(tzinfo=timezone.utc)
    deadline = deadline.replace(hour=23, minute=59)
    return round_id, month_start.isoformat(), month_end.isoformat(), deadline


def weekly_cycle_spec(calendar: dict[str, Any], today: date) -> tuple[str, str, str, datetime]:
    js_anchor = max(0, min(6, int(calendar.get("weeklyCycleWeekday") if calendar.get("weeklyCycleWeekday") is not None else 1)))
    python_anchor = (js_anchor - 1) % 7
    start = today - timedelta(days=(today.weekday() - python_anchor) % 7)
    end = start + timedelta(days=6)
    deadline = datetime.combine(end - timedelta(days=1), datetime.min.time()).replace(tzinfo=timezone.utc)
    deadline = deadline.replace(hour=23, minute=59)
    return f"weekly_{start.isoformat()}", start.isoformat(), end.isoformat(), deadline


def send_email(recipient: str, subject: str, body: str) -> None:
    sender = required_env("SMTP_USER")
    password = required_env("SMTP_PASS")

    message = EmailMessage()
    message["From"] = sender
    message["To"] = recipient
    message["Subject"] = subject
    message.set_content(body)

    host = os.environ.get("SMTP_HOST", "").strip() or "smtp.gmail.com"
    try:
        port = int(os.environ.get("SMTP_PORT", "").strip() or "465")
    except ValueError as error:
        raise RuntimeError("SMTP_PORT debe ser un número entero.") from error

    with smtplib.SMTP_SSL(host, port, context=ssl.create_default_context(), timeout=30) as smtp:
        smtp.login(sender, password)
        smtp.send_message(message)


def player_emails(players: list[dict[str, Any]]) -> list[dict[str, str]]:
    results = []
    for player in players:
        name = str(player.get("name") or "Jugador").strip()
        email = str(player.get("email") or "").strip()
        if email:
            results.append({"name": name, "email": email, "id": str(player.get("id", ""))})
    return results


def calendar_app_url(calendar_id: str) -> str:
    app_url = required_env("APP_URL")
    separator = "&" if urllib.parse.urlsplit(app_url).query else "?"
    return f"{app_url}{separator}calendar={urllib.parse.quote(calendar_id, safe='')}"


def notification_settings(
    project_id: str, token: str, uid: str, fallback_email: str
) -> tuple[dict[str, bool], dict[str, bool], str]:
    profile = get_document(project_id, token, f"users/{uid}") or {}
    saved = profile.get("notificationPreferences")
    saved = saved if isinstance(saved, dict) else {}
    default_channels = {"email": True, "inApp": True, "push": False}
    default_events = {
        "roundStarted": True, "roundResults": True, "dateChanges": True, "accessRequests": True,
        "requestDecisions": True, "reopenRequests": True,
    }
    saved_channels = saved.get("channels")
    saved_events = saved.get("events")
    channels = {**default_channels, **(saved_channels if isinstance(saved_channels, dict) else {})}
    events = {**default_events, **(saved_events if isinstance(saved_events, dict) else {})}
    email = str(profile.get("email") or fallback_email).strip()
    return channels, events, email


def send_push_message(
    project_id: str,
    token: str,
    device_token: str,
    title: str,
    body: str,
    url: str,
) -> None:
    endpoint = (
        f"https://fcm.googleapis.com/v1/projects/{urllib.parse.quote(project_id, safe='')}"
        "/messages:send"
    )
    payload = {
        "message": {
            "token": device_token,
            "data": {"title": title, "body": body, "url": url},
        }
    }
    request = urllib.request.Request(
        endpoint,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            response.read()
    except urllib.error.HTTPError as error:
        details = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Firebase Messaging devolvió HTTP {error.code}: {details[:1000]}") from error
    except urllib.error.URLError as error:
        raise RuntimeError(f"No se pudo conectar con Firebase Messaging: {error.reason}") from error


def deliver_user_notification(
    project_id: str,
    token: str,
    uid: str,
    fallback_email: str,
    category: str,
    event_key: str,
    title: str,
    body: str,
    calendar_id: str,
) -> int:
    channels, events, email = notification_settings(project_id, token, uid, fallback_email)
    if not events.get(category, True):
        return 0
    url = calendar_app_url(calendar_id)
    delivered = 0
    if channels.get("inApp", True):
        notification_id = hashlib.sha256(event_key.encode("utf-8")).hexdigest()
        patch_document(
            project_id,
            token,
            f"users/{uid}/notifications/{notification_id}",
            {
                "eventKey": event_key,
                "category": category,
                "title": title,
                "body": body,
                "calendarId": calendar_id,
                "createdAt": datetime.now(timezone.utc),
                "readAt": None,
            },
        )
        delivered += 1
    if channels.get("email", True) and email:
        send_email(email, title, f"{body}\n\nAbrir calendario:\n{url}\n")
        delivered += 1
    if channels.get("push", False):
        devices = list_documents(project_id, f"users/{uid}/pushTokens", token)
        for device in devices:
            device_token = str(device.get("token") or "")
            if not device_token:
                continue
            try:
                send_push_message(project_id, token, device_token, title, body, url)
                delivered += 1
            except RuntimeError as error:
                if "UNREGISTERED" not in str(error) and "NOT_FOUND" not in str(error):
                    raise
                delete_document(
                    project_id, token,
                    f"users/{uid}/pushTokens/{device['id']}",
                )
                print(f"Se eliminó un token push caducado de {uid}.")
    return delivered


def send_reminders(
    players: list[dict[str, Any]],
    participation: list[dict[str, Any]],
    month: str,
    calendar: dict[str, Any],
    project_id: str | None = None,
    token: str | None = None,
) -> int:
    marked = {
        str(record.get("playerId", ""))
        for record in participation
        if record.get("completed") is True
    }
    app_url = calendar_app_url(str(calendar["id"]))
    recipients = [player for player in player_emails(players) if player["id"] not in marked]
    sent = 0
    for player in recipients:
        if project_id and token:
            channels, _, email = notification_settings(
                project_id, token, player["id"], player["email"]
            )
            if not channels.get("email", True) or not email:
                continue
        else:
            email = player["email"]
        send_email(
            email,
            f"{calendar.get('name', 'Calendario')} · disponibilidad de {month}",
            (
                f"Hola, {player['name']}:\n\n"
                f"Aún no has marcado ningún día para la partida de {month}. "
                "Por favor, rellena tu disponibilidad antes del día 5:\n\n"
                f"{app_url}\n\n¡Gracias!"
            ),
        )
        print(f"Aviso enviado a {email}.")
        sent += 1
    if not recipients:
        print(f"No hay recordatorios pendientes para {calendar.get('name', calendar['id'])} · {month}.")
    return sent


def result_summary(
    records: list[dict[str, Any]],
    players: list[dict[str, Any]],
    month: str,
    calendar: dict[str, Any] | None = None,
) -> str:
    _, _, year, month_number = month_bounds(month)
    start, following, _, _ = month_bounds(month)
    first_day = date.fromisoformat(start)
    last_day = date.fromisoformat(following)
    calendar = calendar or {}
    dates = {
        first_day + timedelta(days=offset)
        for offset in range((last_day - first_day).days)
    }
    for offset in range(int(calendar.get("previousDays") or 0)):
        dates.add(first_day - timedelta(days=offset + 1))
    for offset in range(int(calendar.get("nextDays") or 0)):
        dates.add(last_day + timedelta(days=offset))
    allowed_extra_months = adjacent_months(month)
    for value in calendar.get("extraDates", []):
        if str(value)[:7] not in allowed_extra_months:
            continue
        try:
            dates.add(date.fromisoformat(str(value)))
        except ValueError:
            continue
    names = {
        str(player.get("id", "")): str(player.get("name") or "").strip()
        for player in players
    }
    def display_name(record: dict[str, Any]) -> str:
        return (
            names.get(str(record.get("playerId", "")))
            or str(record.get("playerName") or "").strip()
            or "Jugador"
        )
    by_day: dict[date, list[dict[str, Any]]] = {}
    for record in records:
        try:
            day = date.fromisoformat(str(record.get("date", "")))
        except ValueError:
            continue
        if day in dates:
            by_day.setdefault(day, []).append(record)

    ranked = []
    for day in dates:
        entries = by_day.get(day, [])
        yes = [entry for entry in entries if entry.get("status") == "yes"]
        cond = [entry for entry in entries if entry.get("status") == "cond"]
        no = [entry for entry in entries if entry.get("status") == "no"]
        score = len(yes) * 2 + len(cond) - len(no) * 3
        ranked.append((score, day, yes, cond, no))
    ranked.sort(key=lambda item: (-item[0], item[1]))

    lines = [f"Disponibilidad de {calendar.get('name', 'la partida')} · {month}", ""]
    for score, day, yes, cond, no in ranked:
        lines.append(f"{day:%d/%m/%Y} · {score:+d} puntos")
        lines.append("  SÍ: " + (", ".join(display_name(item) for item in yes) or "—"))
        conditions = [
            display_name(item)
            + (f" ({str(item.get('note', '')).strip()})" if str(item.get("note", "")).strip() else "")
            for item in cond
        ]
        lines.append("  CONDICIONES: " + (", ".join(conditions) or "—"))
        lines.append("  NO: " + (", ".join(display_name(item) for item in no) or "—"))
        lines.append("")
    return "\n".join(lines)


def participation_is_late(record: dict[str, Any]) -> bool:
    if record.get("legacy") is True:
        return False
    try:
        _, _, year, month_number = month_bounds(str(record.get("month", "")))
        submitted_at = datetime.fromisoformat(
            str(record.get("submittedAt", "")).replace("Z", "+00:00")
        )
    except (RuntimeError, ValueError):
        return False
    if submitted_at.tzinfo is None:
        submitted_at = submitted_at.replace(tzinfo=timezone.utc)
    deadline = datetime(year, month_number, 6, tzinfo=timezone.utc)
    return submitted_at >= deadline


def send_results(
    players: list[dict[str, Any]],
    records: list[dict[str, Any]],
    participation: list[dict[str, Any]],
    month: str,
    calendar: dict[str, Any],
) -> int:
    recipients = player_emails(players)
    if not recipients:
        print("No hay jugadores con correo registrado; no se enviaron resultados.")
        return 0

    app_url = calendar_app_url(str(calendar["id"]))
    summary = result_summary(records, players, month, calendar)
    player_names = {
        str(player.get("id", "")): str(player.get("name") or "Jugador").strip()
        for player in players
    }
    responded_ids = {
        str(record.get("playerId", ""))
        for record in [*records, *participation]
        if record.get("playerId")
    }
    missing = [
        str(player.get("name") or "Jugador").strip()
        for player in players
        if str(player.get("id", "")) not in responded_ids
    ]
    late = [
        player_names.get(str(record.get("playerId", "")), "Jugador")
        for record in participation
        if participation_is_late(record)
    ]
    participation_summary = (
        "Participación del mes:\n"
        + "Pendientes (plazo vencido): "
        + (", ".join(missing) or "Nadie")
        + "\nRespuestas tardías: "
        + (", ".join(late) or "Ninguna")
        + "\n\n"
    )
    for player in recipients:
        send_email(
            player["email"],
            f"{calendar.get('name', 'Calendario')} · resultados de {month}",
            (
                f"Hola, {player['name']}:\n\n"
                f"{participation_summary}"
                f"{summary}\nConsulta o actualiza el calendario:\n{app_url}\n"
            ),
        )
        print(f"Resultados enviados a {player['email']}.")
    return len(recipients)


def parse_timestamp(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed.astimezone(timezone.utc)


def round_summary(
    records: list[dict[str, Any]],
    players: list[dict[str, Any]],
    round_data: dict[str, Any],
    approved_request_ids: set[str] | None = None,
    final_date_count: int = 1,
) -> tuple[str, list[str]]:
    try:
        start = date.fromisoformat(str(round_data["startDate"]))
        end = date.fromisoformat(str(round_data["endDate"]))
    except (KeyError, ValueError) as error:
        raise RuntimeError("Una ronda contiene fechas de inicio/fin inválidas.") from error
    if (end - start).days > 366:
        raise RuntimeError("La duración de una ronda supera el límite de 366 días.")
    names = {str(player.get("id", "")): str(player.get("name") or "").strip() for player in players}

    def name_for(record: dict[str, Any]) -> str:
        return (
            names.get(str(record.get("playerId", "")))
            or str(record.get("playerName") or "").strip()
            or "Participante"
        )

    by_day: dict[date, list[dict[str, Any]]] = {}
    for record in records:
        try:
            day = date.fromisoformat(str(record.get("date", "")))
        except ValueError:
            continue
        request_id = str(record.get("reopenRequestId") or "")
        if start <= day <= end and (not request_id or request_id in (approved_request_ids or set())):
            by_day.setdefault(day, []).append(record)

    ranked: list[tuple[int, date, list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]] = []
    for offset in range((end - start).days + 1):
        day = start + timedelta(days=offset)
        entries = by_day.get(day, [])
        yes = [entry for entry in entries if entry.get("status") == "yes"]
        cond = [entry for entry in entries if entry.get("status") == "cond"]
        no = [entry for entry in entries if entry.get("status") == "no"]
        ranked.append((len(yes) * 2 + len(cond) - len(no) * 3, day, yes, cond, no))
    ranked.sort(key=lambda item: (-item[0], item[1]))
    marked = [item for item in ranked if item[2] or item[3] or item[4]]
    candidates = []
    if marked and marked[0][0] > 0:
        count = max(1, min(31, int(final_date_count or 1)))
        if count == 1:
            candidates = [
                item[1].isoformat() for item in marked
                if item[0] == marked[0][0]
            ]
        else:
            candidates = [
                item[1].isoformat()
                for item in marked[:count]
            ]

    lines = [
        f"Resumen de {round_data.get('recurrence', 'la ronda')} · "
        f"{start:%d/%m/%Y} – {end:%d/%m/%Y}",
        "",
    ]
    for score, day, yes, cond, no in ranked:
        conditions = [
            name_for(item) + (f" ({str(item.get('note', '')).strip()})" if str(item.get("note", "")).strip() else "")
            for item in cond
        ]
        lines.extend([
            f"{('lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo')[day.weekday()]} {day:%d/%m/%Y} · {score:+d} puntos",
            "  SÍ: " + (", ".join(name_for(item) for item in yes) or "—"),
            "  CONDICIONES: " + (", ".join(conditions) or "—"),
            "  NO: " + (", ".join(name_for(item) for item in no) or "—"),
            "",
        ])
    return "\n".join(lines), candidates


def send_round_notice(
    players: list[dict[str, Any]],
    records: list[dict[str, Any]],
    participation: list[dict[str, Any]],
    round_data: dict[str, Any],
    calendar: dict[str, Any],
    selected_dates: list[str] | None = None,
    approved_request_ids: set[str] | None = None,
    project_id: str | None = None,
    token: str | None = None,
    category: str = "roundResults",
) -> int:
    recipients = player_emails(players)
    if not recipients:
        return 0
    summary, _ = round_summary(
        records,
        players,
        round_data,
        approved_request_ids,
        int(calendar.get("finalDateCount", 1) or 1),
    )
    completed = {
        str(item.get("playerId", ""))
        for item in participation
        if item.get("completed") is True
    }
    late = []
    deadline = parse_timestamp(round_data.get("deadlineAt"))
    for item in participation:
        submitted_at = parse_timestamp(item.get("submittedAt"))
        if item.get("completed") is True and deadline and submitted_at and submitted_at > deadline:
            late.append(str(item.get("playerId", "")))
    if deadline:
        late.extend(
            str(record.get("playerId", ""))
            for record in records
            if (updated_at := parse_timestamp(record.get("updatedAt"))) and updated_at > deadline
        )
    late = list(dict.fromkeys(late))
    names = {
        str(player.get("id", "")): str(player.get("name") or "Participante").strip()
        for player in players
    }
    pending = [names.get(str(player.get("id", "")), "Participante") for player in players if str(player.get("id", "")) not in completed]
    url = calendar_app_url(str(calendar["id"]))
    extra = ""
    if selected_dates is not None:
        formatted = ", ".join(
            date.fromisoformat(value).strftime("%d/%m/%Y") for value in selected_dates
        ) or "Sin fechas seleccionadas"
        extra = f"\nFecha(s) final(es) actualmente elegida(s): {formatted}\n"
    body = (
        f"Hola:\n\n"
        f"Ronda de «{calendar.get('name', 'Quedada')}» ({calendar.get('eventName') or calendar.get('eventType', 'actividad')}).\n"
        f"Pendientes: {', '.join(pending) or 'nadie'}.\n"
        f"Respuestas tardías: {', '.join(names.get(uid, 'Participante') for uid in late) or 'ninguna'}.\n"
        f"{extra}\n{summary}\n"
        f"Consulta el calendario para revisar la fecha final propuesta:\n{url}\n"
    )
    title = (
        f"{calendar.get('name', 'Quedada')} · cambio de fecha"
        if category == "dateChanges"
        else f"{calendar.get('name', 'Quedada')} · resultados de la ronda"
    )
    event_stamp = (
        round_data.get("selectionFinalizedAt")
        or round_data.get("closedAt")
        or round_data.get("deadlineAt")
        or round_data.get("roundId", "")
    )
    delivered = 0
    for player in recipients:
        if project_id and token:
            delivered += deliver_user_notification(
                project_id, token, player["id"], player["email"], category,
                f"{calendar.get('id', '')}:{round_data.get('roundId', '')}:{category}:{event_stamp}:{player['id']}",
                title, body, str(calendar["id"]),
            )
        else:
            send_email(player["email"], title, body)
            delivered += 1
        print(f"Aviso de ronda procesado para {player['email']}.")
    return delivered


def maintain_calendars(project_id: str, token: str, calendars: list[dict[str, Any]]) -> tuple[int, int]:
    now = datetime.now(timezone.utc)
    sent = 0
    closed = 0
    for calendar in calendars:
        calendar_id = str(calendar["id"])
        members = list_documents(project_id, f"calendars/{calendar_id}/members", token)
        players = [
            {**member, "id": str(member.get("uid") or member.get("id", ""))}
            for member in members
        ]
        moderators = [player for player in players if player.get("role") in ("owner", "moderator") and player.get("email")]
        invitations = list_documents(project_id, f"calendars/{calendar_id}/invitations", token)
        invitation_url = calendar_app_url(calendar_id)
        for invitation in invitations:
            invitation_email = str(invitation.get("email") or "").strip()
            invitation_id = str(invitation.get("id") or invitation_email)
            if (
                invitation.get("status") == "pending"
                and invitation_email
                and not invitation.get("invitationNoticeSentAt")
            ):
                send_email(
                    invitation_email,
                    f"Invitación a «{calendar.get('name', 'Quedada')}»",
                    f"Hola:\n\n"
                    f"Te han invitado a participar en «{calendar.get('name', 'Quedada')}».\n\n"
                    f"Inicia sesión con {invitation_email} y solicita acceso desde:\n"
                    f"{invitation_url}\n\n"
                    "El propietario o un moderador tendrá que aprobar tu solicitud.",
                )
                patch_document(
                    project_id,
                    token,
                    f"calendars/{calendar_id}/invitations/{invitation_id}",
                    {"invitationNoticeSentAt": now},
                )
                sent += 1
                print(f"Invitación enviada por correo a {invitation_email}.")
        rounds = list_documents(project_id, f"calendars/{calendar_id}/rounds", token)
        recurrence = str(calendar.get("recurrence") or "monthly")
        if recurrence in ("monthly", "weekly"):
            today = now.date()
            if recurrence == "monthly":
                round_id, start_date, end_date, deadline = monthly_cycle_spec(calendar, today)
            else:
                round_id, start_date, end_date, deadline = weekly_cycle_spec(calendar, today)
            current_round = next((item for item in rounds if str(item.get("roundId") or item.get("id")) == round_id), None)
            if current_round is None:
                round_fields = {
                    "roundId": round_id,
                    "periodStartDate": start_date,
                    "startDate": start_date,
                    "endDate": end_date,
                    "recurrence": recurrence,
                    "deadlineAt": deadline,
                    "status": "open",
                    "createdAt": now,
                    "createdBy": "automatic",
                    "selectedDates": [],
                    "selectionLog": [],
                    "completedUids": [],
                    "unlockedPastDates": [],
                    "startedNoticeSentAt": None,
                }
                patch_document(
                    project_id, token,
                    f"calendars/{calendar_id}/rounds/{round_id}",
                    round_fields,
                )
                current_round = {**round_fields, "id": round_id}
                rounds.append(current_round)
            if not current_round.get("startedNoticeSentAt"):
                period_label = f"{start_date} hasta {end_date}"
                for player in players:
                    sent += deliver_user_notification(
                        project_id, token, str(player["id"]), str(player.get("email") or ""),
                        "roundStarted",
                        f"round-start:{calendar_id}:{round_id}",
                        f"Nueva votación en «{calendar.get('name', 'Quedada')}»",
                        f"Ha empezado el periodo {period_label}. Indica tu disponibilidad.",
                        calendar_id,
                    )
                patch_document(
                    project_id, token,
                    f"calendars/{calendar_id}/rounds/{round_id}",
                    {"startedNoticeSentAt": now},
                )
        requests = list_documents(project_id, f"calendars/{calendar_id}/roundRequests", token)
        access_requests = list_documents(project_id, f"calendars/{calendar_id}/accessRequests", token)
        for access_request in access_requests:
            request_id = str(access_request.get("id", ""))
            request_uid = str(access_request.get("uid") or request_id)
            if access_request.get("status") == "pending" and not access_request.get("notificationSentAt"):
                event_stamp = access_request.get("requestedAt", request_id)
                for moderator in moderators:
                    sent += deliver_user_notification(
                        project_id, token, moderator["id"], moderator["email"],
                        "accessRequests",
                        f"access-pending:{calendar_id}:{request_id}:{event_stamp}:{moderator['id']}",
                        f"Nueva solicitud para «{calendar.get('name', 'Quedada')}»",
                        f"{access_request.get('name') or access_request.get('email') or 'Una persona'} ha solicitado unirse al calendario.",
                        calendar_id,
                    )
                if moderators:
                    patch_document(
                        project_id, token,
                        f"calendars/{calendar_id}/accessRequests/{request_id}",
                        {"notificationSentAt": now},
                    )
            elif access_request.get("status") in ("approved", "rejected") and not access_request.get("decisionNoticeSentAt"):
                approved = access_request.get("status") == "approved"
                decision = "aprobada" if approved else "rechazada"
                sent += deliver_user_notification(
                    project_id, token, request_uid, str(access_request.get("email") or ""),
                    "requestDecisions",
                    f"access-decision:{calendar_id}:{request_id}:{access_request.get('reviewedAt', '')}:{request_uid}",
                    f"Solicitud de acceso {decision}",
                    f"Tu solicitud para unirte a «{calendar.get('name', 'Quedada')}» ha sido {decision}.",
                    calendar_id,
                )
                patch_document(
                    project_id, token,
                    f"calendars/{calendar_id}/accessRequests/{request_id}",
                    {"decisionNoticeSentAt": now},
                )
        for round_data in rounds:
            round_id = str(round_data.get("roundId") or round_data.get("id", ""))
            if not round_id:
                continue
            round_requests = [request for request in requests if request.get("roundId") == round_id]
            provisional = query_round_documents(
                project_id, token, calendar_id, round_id, "provisionalAvailability"
            )
            requests_by_id = {str(request.get("id", "")): request for request in round_requests}
            for record in provisional:
                request = requests_by_id.get(str(record.get("requestId", "")))
                request_at = parse_timestamp(record.get("requestAt"))
                expired = bool(request_at and now >= request_at + timedelta(hours=24))
                if request is None or request.get("status") in ("approved", "rejected", "expired") or expired:
                    delete_document(
                        project_id, token,
                        f"calendars/{calendar_id}/provisionalAvailability/{record['id']}",
                    )
            for late_request in round_requests:
                request_path = f"calendars/{calendar_id}/roundRequests/{late_request['id']}"
                if (
                    late_request.get("status") in ("approved", "rejected")
                    and not late_request.get("decisionNoticeSentAt")
                ):
                    approved = late_request.get("status") == "approved"
                    decision = "aprobada" if approved else "rechazada"
                    sent += deliver_user_notification(
                        project_id, token, str(late_request["uid"]), str(late_request.get("email") or ""),
                        "requestDecisions",
                        f"reopen-decision:{calendar_id}:{round_id}:{late_request['uid']}:{late_request.get('reviewedAt', '')}",
                        f"Solicitud tardía {decision}",
                        f"Tu solicitud para participar tarde en «{calendar.get('name', 'Quedada')}» ha sido {decision}.",
                        calendar_id,
                    )
                    patch_document(project_id, token, request_path, {"decisionNoticeSentAt": now})
                    continue
                if late_request.get("status") != "pending":
                    continue
                requested_at = parse_timestamp(late_request.get("requestedAt"))
                if requested_at and now >= requested_at + timedelta(hours=24):
                    patch_document(project_id, token, request_path, {"status": "expired"})
                    print(f"Solicitud tardía expirada: {calendar_id}/{round_id}/{late_request['uid']}.")
                    sent += deliver_user_notification(
                        project_id, token, str(late_request["uid"]), str(late_request.get("email") or ""),
                        "requestDecisions",
                        f"reopen-expired:{calendar_id}:{round_id}:{late_request['uid']}:{late_request.get('requestedAt', '')}",
                        "Solicitud de participación tardía caducada",
                        f"Tu solicitud para participar tarde en «{calendar.get('name', 'Quedada')}» ha caducado sin aprobación.",
                        calendar_id,
                    )
                    patch_document(project_id, token, request_path, {"decisionNoticeSentAt": now})
                    continue
                if not late_request.get("notificationSentAt"):
                    for moderator in moderators:
                        sent += deliver_user_notification(
                            project_id, token, moderator["id"], moderator["email"],
                            "reopenRequests",
                            f"reopen-pending:{calendar_id}:{round_id}:{late_request['uid']}:{late_request.get('requestedAt', '')}:{moderator['id']}",
                            f"Solicitud para participar tarde en «{calendar.get('name', 'Quedada')}»",
                            f"{late_request.get('name', 'Un participante')} solicita responder tarde a la ronda {round_id}.",
                            calendar_id,
                        )
                    if moderators:
                        patch_document(project_id, token, request_path, {"notificationSentAt": now})

            if round_data.get("status") == "closed":
                results_sent_before = bool(round_data.get("resultsSentAt"))
                if not results_sent_before:
                    records = query_round_documents(project_id, token, calendar_id, round_id, "availability")
                    participation = query_round_documents(project_id, token, calendar_id, round_id, "participation")
                    approved_ids = {
                        str(request.get("id", ""))
                        for request in round_requests
                        if request.get("status") == "approved"
                    }
                    final_dates = round_data.get("selectedDates", []) if round_data.get("selectionFinalizedAt") else None
                    sent += send_round_notice(
                        players, records, participation, round_data, calendar,
                        selected_dates=final_dates, approved_request_ids=approved_ids,
                        project_id=project_id, token=token, category="roundResults",
                    )
                    updates = {"resultsSentAt": now}
                    if final_dates is not None:
                        updates["selectionNoticeSentAt"] = now
                    patch_document(project_id, token, f"calendars/{calendar_id}/rounds/{round_id}", updates)
                if (
                    results_sent_before
                    and round_data.get("selectionFinalizedAt")
                    and not round_data.get("selectionNoticeSentAt")
                ):
                    records = query_round_documents(project_id, token, calendar_id, round_id, "availability")
                    participation = query_round_documents(project_id, token, calendar_id, round_id, "participation")
                    approved_ids = {
                        str(request.get("id", ""))
                        for request in round_requests
                        if request.get("status") == "approved"
                    }
                    sent += send_round_notice(
                        players, records, participation, round_data, calendar,
                        round_data.get("selectedDates", []), approved_ids,
                        project_id=project_id, token=token, category="dateChanges",
                    )
                    patch_document(project_id, token, f"calendars/{calendar_id}/rounds/{round_id}", {"selectionNoticeSentAt": now})
                continue

            deadline = parse_timestamp(round_data.get("deadlineAt"))
            if not deadline:
                print(f"Ronda sin deadline válido: {calendar_id}/{round_id}.", file=sys.stderr)
                continue
            participation = query_round_documents(project_id, token, calendar_id, round_id, "participation")
            completed = {
                str(item.get("playerId", ""))
                for item in participation
                if item.get("completed") is True
            }
            member_ids = {str(player.get("id", "")) for player in players}
            all_complete = bool(member_ids) and member_ids.issubset(completed)
            reopen_until = parse_timestamp(round_data.get("reopenUntil"))
            grace_end = reopen_until or (deadline + timedelta(hours=24))
            should_close = (
                now >= reopen_until
                if reopen_until
                else (all_complete and now >= deadline) or now >= grace_end
            )
            if not should_close:
                continue
            update_time = round_data.get("_updateTime")
            if not isinstance(update_time, str) or not update_time:
                raise RuntimeError(
                    f"No se pudo proteger el cierre concurrente de la ronda {calendar_id}/{round_id}: "
                    "Firestore no devolvió updateTime."
                )
            records = query_round_documents(project_id, token, calendar_id, round_id, "availability")
            approved_ids = {
                str(request.get("id", ""))
                for request in round_requests
                if request.get("status") == "approved"
            }
            _, candidates = round_summary(
                records,
                players,
                round_data,
                approved_ids,
                int(calendar.get("finalDateCount", 1) or 1),
            )
            available_dates = [
                (date.fromisoformat(str(round_data["startDate"])) + timedelta(days=offset)).isoformat()
                for offset in range(
                    (date.fromisoformat(str(round_data["endDate"])) - date.fromisoformat(str(round_data["startDate"]))).days + 1
                )
            ]
            completed_uids = sorted(completed & member_ids)
            patch_document(
                project_id,
                token,
                f"calendars/{calendar_id}/rounds/{round_id}",
                {
                    "status": "closed",
                    "closedAt": now,
                    "closedBy": "automatic",
                    "completedUids": completed_uids,
                    "candidateDates": candidates,
                    "availableDates": available_dates,
                    "selectedDates": candidates,
                    "selectionFinalizedAt": now if candidates else None,
                    "selectionFinalizedBy": "automatic" if candidates else None,
                },
                current_update_time=update_time,
            )
            updated_round = {
                **round_data, "status": "closed", "candidateDates": candidates,
                "selectedDates": candidates,
                "selectionFinalizedAt": now if candidates else None,
                "selectionFinalizedBy": "automatic" if candidates else None,
            }
            sent += send_round_notice(
                players, records, participation, updated_round, calendar,
                selected_dates=candidates if candidates else None,
                approved_request_ids=approved_ids,
            )
            close_markers = {"resultsSentAt": now}
            if candidates:
                close_markers["selectionNoticeSentAt"] = now
            patch_document(
                project_id,
                token,
                f"calendars/{calendar_id}/rounds/{round_id}",
                close_markers,
            )
            closed += 1
            print(f"Ronda cerrada automáticamente: {calendar_id}/{round_id}.")
    return closed, sent


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", required=True, choices=("reminder", "results", "maintenance"))
    parser.add_argument(
        "--month",
        help="Mes YYYY-MM (por defecto: mes actual para avisos y mes anterior para resultados).",
    )
    args = parser.parse_args()

    project_id = os.environ.get("FIRESTORE_PROJECT_ID", "").strip() or "configurador-rol"
    token = get_access_token()
    if args.mode == "maintenance":
        deleted_accounts = delete_expired_accounts(project_id, token)
        calendars = list_documents(project_id, "calendars", token)
        closed, sent = maintain_calendars(project_id, token, calendars)
        print(
            f"Mantenimiento terminado: {deleted_accounts} cuenta(s) eliminadas; "
            f"{closed} ronda(s) cerradas; {sent} aviso(s) entregados; "
            f"calendarios {len(calendars)}."
        )
        return 0

    calendars = list_documents(project_id, "calendars", token)
    month = args.month or (
        current_month() if args.mode == "reminder" else previous_month(current_month())
    )
    month_bounds(month)
    sent = 0
    for calendar in calendars:
        calendar_id = str(calendar["id"])
        members = list_documents(project_id, f"calendars/{calendar_id}/members", token)
        players = [
            {**member, "id": str(member.get("uid") or member.get("id", ""))}
            for member in members
        ]
        round_id = f"monthly_{month}"
        rounds = list_documents(project_id, f"calendars/{calendar_id}/rounds", token)
        round_data = next((item for item in rounds if item.get("roundId") == round_id), None)
        if not round_data:
            print(f"No existe la ronda {round_id} en {calendar.get('name', calendar_id)}.")
            continue
        records = query_round_documents(project_id, token, calendar_id, round_id, "availability")
        participation = query_round_documents(project_id, token, calendar_id, round_id, "participation")
        requests = list_documents(project_id, f"calendars/{calendar_id}/roundRequests", token)
        approved_ids = {
            str(request.get("id", ""))
            for request in requests
            if request.get("roundId") == round_id and request.get("status") == "approved"
        }
        if args.mode == "reminder":
            deadline = parse_timestamp(round_data.get("deadlineAt"))
            if deadline and datetime.now(timezone.utc) >= deadline:
                print(f"Se omite el recordatorio: el plazo ya cerró para {calendar.get('name', calendar_id)}.")
                continue
            sent += send_reminders(
                players, participation, month, calendar, project_id=project_id, token=token
            )
        else:
            if round_data.get("resultsSentAt"):
                print(f"Resultados ya enviados: {calendar.get('name', calendar_id)} · {month}.")
                continue
            final_dates = (
                round_data.get("selectedDates", [])
                if round_data.get("selectionFinalizedAt") else None
            )
            sent += send_round_notice(
                players, records, participation, round_data, calendar,
                selected_dates=final_dates,
                approved_request_ids=approved_ids,
                project_id=project_id,
                token=token,
            )
            patch_document(
                project_id, token, f"calendars/{calendar_id}/rounds/{round_id}",
                {
                    "resultsSentAt": datetime.now(timezone.utc),
                    **({"selectionNoticeSentAt": datetime.now(timezone.utc)} if final_dates is not None else {}),
                },
            )
    print(f"Proceso terminado: {sent} aviso(s) entregados; mes {month}; calendarios {len(calendars)}.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (RuntimeError, urllib.error.URLError, smtplib.SMTPException) as error:
        print(f"Error: {error}", file=sys.stderr)
        sys.exit(1)
