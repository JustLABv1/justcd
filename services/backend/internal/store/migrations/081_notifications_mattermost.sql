ALTER TABLE notification_destinations DROP CONSTRAINT notification_destinations_provider_check;
ALTER TABLE notification_destinations ADD CONSTRAINT notification_destinations_provider_check CHECK(provider IN ('slack','teams','email','webhook','telegram','mattermost'));
