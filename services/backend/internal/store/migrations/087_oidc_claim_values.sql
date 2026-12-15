-- The group or role values an identity presented at its last sign-in. Lets a
-- changed group mapping take effect without waiting for everyone to sign in
-- again. NULL means the values are not known yet (signed in before this).
ALTER TABLE oidc_identities ADD COLUMN claim_values TEXT[];
