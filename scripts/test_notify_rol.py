import hashlib
import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import notify_rol


class NotificationDeliveryTests(unittest.TestCase):
    def test_defaults_keep_email_and_in_app_enabled_but_push_disabled(self):
        with patch.object(notify_rol, "get_document", return_value=None):
            channels, events, email = notify_rol.notification_settings(
                "project", "token", "user-1", "member@example.com"
            )

        self.assertEqual(channels, {"email": True, "inApp": True, "push": False})
        self.assertTrue(all(events.values()))
        self.assertEqual(email, "member@example.com")

    def test_disabled_event_category_sends_nothing(self):
        profile = {
            "notificationPreferences": {
                "channels": {"email": True, "inApp": True, "push": False},
                "events": {
                    "roundResults": True, "dateChanges": False, "accessRequests": True,
                    "requestDecisions": True, "reopenRequests": True,
                },
            }
        }
        with (
            patch.object(notify_rol, "get_document", return_value=profile),
            patch.object(notify_rol, "patch_document") as save_notification,
            patch.object(notify_rol, "send_email") as send_email,
        ):
            sent = notify_rol.deliver_user_notification(
                "project", "token", "user-1", "member@example.com",
                "dateChanges", "change-1", "Fecha modificada", "Se ha cambiado la fecha.", "calendar-1",
            )

        self.assertEqual(sent, 0)
        save_notification.assert_not_called()
        send_email.assert_not_called()

    def test_enabled_email_and_in_app_channels_deliver_once(self):
        profile = {
            "email": "member@example.com",
            "notificationPreferences": {
                "channels": {"email": True, "inApp": True, "push": False},
                "events": {
                    "roundResults": True, "dateChanges": True, "accessRequests": True,
                    "requestDecisions": True, "reopenRequests": True,
                },
            },
        }
        event_key = "selection:calendar-1:round-1:user-1"
        notification_id = hashlib.sha256(event_key.encode("utf-8")).hexdigest()
        with (
            patch.dict(os.environ, {"APP_URL": "https://example.test/"}),
            patch.object(notify_rol, "get_document", return_value=profile),
            patch.object(notify_rol, "patch_document") as save_notification,
            patch.object(notify_rol, "send_email") as send_email,
        ):
            sent = notify_rol.deliver_user_notification(
                "project", "token", "user-1", "member@example.com",
                "dateChanges", event_key, "Fecha modificada", "Se ha cambiado la fecha.", "calendar-1",
            )

        self.assertEqual(sent, 2)
        self.assertEqual(save_notification.call_args.args[2], f"users/user-1/notifications/{notification_id}")
        send_email.assert_called_once()
        self.assertEqual(send_email.call_args.args[0], "member@example.com")


class AccountDeletionTests(unittest.TestCase):
    def test_account_deletion_is_due_only_at_or_after_24_hours(self):
        requested_at = datetime(2026, 1, 1, 12, tzinfo=timezone.utc)
        requested_timestamp = requested_at.isoformat()

        self.assertFalse(notify_rol.deletion_is_due(
            requested_timestamp, requested_at + timedelta(hours=23, minutes=59)
        ))
        self.assertTrue(notify_rol.deletion_is_due(
            requested_timestamp, requested_at + timedelta(hours=24)
        ))
        self.assertTrue(notify_rol.deletion_is_due(
            requested_timestamp, requested_at + timedelta(hours=24, seconds=1)
        ))

    def test_invalid_deletion_timestamp_is_not_due(self):
        self.assertFalse(notify_rol.deletion_is_due("invalid"))

    def test_expired_accounts_are_cleaned_but_pending_accounts_are_kept(self):
        now = datetime.now(timezone.utc)
        users = [
            {
                "id": "expired-user",
                "deletionRequestedAt": (now - timedelta(hours=25)).isoformat(),
            },
            {
                "id": "pending-user",
                "deletionRequestedAt": (now - timedelta(hours=23)).isoformat(),
            },
        ]
        with (
            patch.object(notify_rol, "list_documents", side_effect=[users, []]),
            patch.object(notify_rol, "delete_expired_account") as delete_account,
        ):
            deleted = notify_rol.delete_expired_accounts("project", "token")

        self.assertEqual(deleted, 1)
        delete_account.assert_called_once_with("project", "token", users[0], [])


if __name__ == "__main__":
    unittest.main()
