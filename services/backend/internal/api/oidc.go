package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/justlab/justcd/services/backend/internal/security"
	"github.com/justlab/justcd/services/backend/internal/store"
	"golang.org/x/oauth2"
)

type oidcClaims struct {
	Subject       string `json:"sub"`
	Email         string `json:"email"`
	EmailVerified bool   `json:"email_verified"`
	Name          string `json:"name"`
}

func (s *Server) oidcStart(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	provider, err := s.Store.OIDCProviderByID(r.Context(), r.PathValue("providerID"))
	if err != nil || !provider.Enabled {
		writeError(w, http.StatusNotFound, "OIDC provider not found")
		return
	}
	clientSecret, err := security.Decrypt(s.EncryptionKey, provider.ClientSecret, "oidc-provider:"+provider.ID)
	if err != nil {
		s.Logger.Error("could not decrypt OIDC provider secret", "providerId", provider.ID, "error", err)
		writeError(w, http.StatusInternalServerError, "OIDC provider is unavailable")
		return
	}
	providerClient, reason, status, err := discoverOIDC(ctx, provider.Issuer)
	if err != nil {
		s.writeOIDCDiscoveryError(w, r, provider.ID, reason, status)
		return
	}
	state, _, err := security.RandomToken(32)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not start OIDC login")
		return
	}
	nonce, _, err := security.RandomToken(24)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not start OIDC login")
		return
	}
	verifier := oauth2.GenerateVerifier()
	if err := s.Store.CreateOIDCState(r.Context(), security.HashToken(state), provider.ID, nonce, verifier, time.Now().Add(10*time.Minute)); err != nil {
		writeStoreError(w, "could not start OIDC login")
		return
	}
	callbackPath := "/api/v1/auth/oidc/" + provider.ID + "/callback"
	config := oauth2.Config{ClientID: provider.ClientID, ClientSecret: string(clientSecret), Endpoint: providerClient.Endpoint(), RedirectURL: provider.RedirectURL, Scopes: []string{oidc.ScopeOpenID, "email", "profile"}}
	authURL := config.AuthCodeURL(state, oauth2.SetAuthURLParam("nonce", nonce), oauth2.S256ChallengeOption(verifier))
	http.SetCookie(w, &http.Cookie{Name: "justcd_oidc_" + provider.ID, Value: state, Path: callbackPath, HttpOnly: true, Secure: s.Config.SessionCookieSecure, SameSite: http.SameSiteLaxMode, Expires: time.Now().Add(10 * time.Minute), MaxAge: 600})
	http.Redirect(w, r, authURL, http.StatusFound)
}

func (s *Server) oidcCallback(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	providerID := r.PathValue("providerID")
	stateCookie, err := r.Cookie("justcd_oidc_" + providerID)
	if err != nil || !sameString(stateCookie.Value, r.URL.Query().Get("state")) {
		writeError(w, http.StatusBadRequest, "OIDC state validation failed")
		return
	}
	defer http.SetCookie(w, &http.Cookie{Name: stateCookie.Name, Value: "", Path: "/api/v1/auth/oidc/" + providerID + "/callback", HttpOnly: true, Secure: s.Config.SessionCookieSecure, SameSite: http.SameSiteLaxMode, MaxAge: -1, Expires: time.Unix(1, 0)})
	state, err := s.Store.ConsumeOIDCState(r.Context(), security.HashToken(stateCookie.Value))
	if err != nil || state.ProviderID != providerID {
		writeError(w, http.StatusBadRequest, "OIDC login state expired")
		return
	}
	if providerError := r.URL.Query().Get("error"); providerError != "" {
		http.Redirect(w, r, s.Config.FrontendURL+"/login?error=provider", http.StatusFound)
		return
	}
	code := r.URL.Query().Get("code")
	if code == "" {
		writeError(w, http.StatusBadRequest, "OIDC authorization code is missing")
		return
	}
	provider, err := s.Store.OIDCProviderByID(r.Context(), providerID)
	if err != nil || !provider.Enabled {
		writeError(w, http.StatusNotFound, "OIDC provider not found")
		return
	}
	clientSecret, err := security.Decrypt(s.EncryptionKey, provider.ClientSecret, "oidc-provider:"+provider.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "OIDC provider is unavailable")
		return
	}
	oidcProvider, reason, status, err := discoverOIDC(ctx, provider.Issuer)
	if err != nil {
		s.writeOIDCDiscoveryError(w, r, provider.ID, reason, status)
		return
	}
	oauthConfig := oauth2.Config{ClientID: provider.ClientID, ClientSecret: string(clientSecret), Endpoint: oidcProvider.Endpoint(), RedirectURL: provider.RedirectURL, Scopes: []string{oidc.ScopeOpenID, "email", "profile"}}
	token, err := oauthConfig.Exchange(ctx, code, oauth2.VerifierOption(state.Verifier))
	if err != nil {
		s.Logger.Warn("OIDC token exchange failed", "providerId", providerID, "error", err)
		writeError(w, http.StatusUnauthorized, "OIDC login could not be completed")
		return
	}
	rawIDToken, ok := token.Extra("id_token").(string)
	if !ok {
		writeError(w, http.StatusUnauthorized, "OIDC provider returned no ID token")
		return
	}
	idToken, err := oidcProvider.Verifier(&oidc.Config{ClientID: provider.ClientID}).Verify(ctx, rawIDToken)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "OIDC ID token validation failed")
		return
	}
	if !sameString(idToken.Nonce, state.Nonce) {
		writeError(w, http.StatusUnauthorized, "OIDC nonce validation failed")
		return
	}
	claims := oidcClaims{}
	if err := idToken.Claims(&claims); err != nil || claims.Subject == "" || claims.Email == "" || !claims.EmailVerified {
		writeError(w, http.StatusUnauthorized, "OIDC account must provide a verified email address")
		return
	}
	var raw map[string]json.RawMessage
	groups := []string{}
	if err := idToken.Claims(&raw); err == nil {
		value := claimAt(raw, provider.GroupsClaim)
		groups, err = validOIDCClaim(value)
		if err != nil {
			s.Logger.Warn("OIDC group claim rejected", "providerId", providerID, "claim", provider.GroupsClaim, "reason", err.Error(), "jsonType", jsonKind(value))
			writeError(w, http.StatusUnauthorized, "OIDC group claim has an invalid format")
			return
		}
	}
	// Keycloak puts realm and client roles only into the access token
	// unless a mapper adds them to the ID token too.
	groups = mergeClaimValues(groups, s.accessTokenClaimValues(ctx, oidcProvider, provider, token.AccessToken))
	user, err := s.Store.ResolveOIDCUser(ctx, provider.ID, claims.Subject, strings.ToLower(claims.Email), claims.Name, groups)
	if errors.Is(err, store.ErrOIDCSignupDisabled) || errors.Is(err, store.ErrOIDCDomainNotAllowed) {
		writeError(w, http.StatusForbidden, err.Error()+"; ask an instance administrator to add you")
		return
	}
	if err != nil {
		s.Logger.Error("OIDC user mapping failed", "providerId", providerID, "error", err)
		writeStoreError(w, "could not provision OIDC identity")
		return
	}
	sessionToken, csrfToken, err := s.issueSession(r, user)
	if err != nil {
		writeSessionError(w, err)
		return
	}
	s.setSessionCookies(w, sessionToken, csrfToken)
	http.Redirect(w, r, s.Config.FrontendURL, http.StatusFound)
}

func (s *Server) listPublicProviders(w http.ResponseWriter, r *http.Request) {
	items, err := s.Store.ListOIDCProviders(r.Context())
	if err != nil {
		writeStoreError(w, "could not load login providers")
		return
	}
	public := make([]map[string]string, 0)
	for _, p := range items {
		if p.Enabled {
			public = append(public, map[string]string{"id": p.ID, "name": p.Name})
		}
	}
	settings, err := s.Store.InstanceSettings(r.Context())
	if err != nil {
		writeStoreError(w, "could not load login providers")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": public, "localLoginEnabled": s.localLoginAllowed(settings), "registrationEnabled": settings.LocalRegistrationEnabled && s.localLoginAllowed(settings)})
}

func (s *Server) listOIDCProviders(w http.ResponseWriter, r *http.Request) {
	items, err := s.Store.ListOIDCProviders(r.Context())
	if err != nil {
		writeStoreError(w, "could not load OIDC providers")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) createOIDCProvider(w http.ResponseWriter, r *http.Request) {
	s.saveOIDCProvider(w, r, false)
}
func (s *Server) updateOIDCProvider(w http.ResponseWriter, r *http.Request) {
	s.saveOIDCProvider(w, r, true)
}

func (s *Server) saveOIDCProvider(w http.ResponseWriter, r *http.Request, updating bool) {
	var input struct {
		Name         string `json:"name"`
		Issuer       string `json:"issuer"`
		ClientID     string `json:"clientId"`
		ClientSecret string `json:"clientSecret"`
		RedirectURL  string `json:"redirectUrl"`
		GroupsClaim  string `json:"groupsClaim"`
		Enabled      *bool  `json:"enabled"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	input.Issuer = strings.TrimSpace(input.Issuer)
	issuer, err := url.Parse(input.Issuer)
	if err != nil || issuer.Host == "" || issuer.User != nil || issuer.RawQuery != "" || issuer.Fragment != "" || (issuer.Scheme != "https" && issuer.Hostname() != "localhost" && issuer.Hostname() != "127.0.0.1") {
		writeError(w, http.StatusBadRequest, "issuer must be an HTTPS URL (localhost may use HTTP)")
		return
	}
	if input.Name == "" || len(input.Name) > 100 || input.ClientID == "" || len(input.ClientID) > 256 || (!updating && input.ClientSecret == "") || len(input.ClientSecret) > 4096 {
		writeError(w, http.StatusBadRequest, "name, clientId, and clientSecret are required")
		return
	}
	id := store.NewID()
	var existing store.OIDCProvider
	if updating {
		id = r.PathValue("providerID")
		var err error
		existing, err = s.Store.OIDCProviderByID(r.Context(), id)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				writeError(w, http.StatusNotFound, "OIDC provider not found")
			} else {
				writeStoreError(w, "could not load OIDC provider")
			}
			return
		}
	}
	redirect := s.Config.PublicURL + "/api/v1/auth/oidc/" + id + "/callback"
	if strings.TrimSpace(input.RedirectURL) != "" && strings.TrimSpace(input.RedirectURL) != redirect {
		writeError(w, http.StatusBadRequest, "redirectUrl must match the configured JustCD public URL callback")
		return
	}
	redirectURL, err := url.Parse(redirect)
	if err != nil || redirectURL.Host == "" || redirectURL.User != nil || redirectURL.RawQuery != "" || redirectURL.Fragment != "" || (redirectURL.Scheme != "https" && redirectURL.Hostname() != "localhost" && redirectURL.Hostname() != "127.0.0.1") {
		writeError(w, http.StatusBadRequest, "redirectUrl must be an absolute HTTPS URL")
		return
	}
	claim := strings.TrimSpace(input.GroupsClaim)
	if claim == "" {
		claim = "groups"
	}
	if len(claim) > 128 || strings.ContainsAny(claim, " \t\r\n") {
		writeError(w, http.StatusBadRequest, "groupsClaim must be a claim name or dot path, such as groups or realm_access.roles")
		return
	}
	enabled := true
	if updating {
		enabled = existing.Enabled
	}
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	cipher := existing.ClientSecret
	if input.ClientSecret != "" {
		cipher, err = security.Encrypt(s.EncryptionKey, []byte(input.ClientSecret), "oidc-provider:"+id)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "could not encrypt OIDC client secret")
			return
		}
	}
	provider := store.OIDCProvider{ID: id, Name: input.Name, Issuer: input.Issuer, ClientID: input.ClientID, ClientSecret: cipher, RedirectURL: redirect, GroupsClaim: claim, Enabled: enabled}
	if updating {
		provider.CreatedAt = existing.CreatedAt
		if err := s.Store.UpdateOIDCProvider(r.Context(), provider); err != nil {
			if errors.Is(err, store.ErrOIDCIssuerInUse) {
				writeError(w, http.StatusConflict, "issuer cannot be changed after users have signed in; create a new provider instead")
				return
			}
			writeStoreError(w, "could not update OIDC provider")
			return
		}
		_ = s.Store.Audit(r.Context(), currentUser(r).ID, "oidc_provider.updated", "oidc_provider", id, map[string]string{"name": provider.Name, "issuer": provider.Issuer})
		provider.ClientSecret = nil
		writeJSON(w, http.StatusOK, provider)
		return
	}
	if err := s.Store.CreateOIDCProvider(r.Context(), provider); err != nil {
		writeStoreError(w, "could not create OIDC provider")
		return
	}
	_ = s.Store.Audit(r.Context(), currentUser(r).ID, "oidc_provider.created", "oidc_provider", id, map[string]string{"name": provider.Name, "issuer": provider.Issuer})
	provider.ClientSecret = nil
	writeJSON(w, http.StatusCreated, provider)
}

func (s *Server) deleteOIDCProvider(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("providerID")
	if err := s.Store.DeleteOIDCProvider(r.Context(), id); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "OIDC provider not found")
		} else {
			writeStoreError(w, "could not delete OIDC provider")
		}
		return
	}
	_ = s.Store.Audit(r.Context(), currentUser(r).ID, "oidc_provider.deleted", "oidc_provider", id, nil)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) listOIDCGroupRoles(w http.ResponseWriter, r *http.Request) {
	if _, err := s.Store.OIDCProviderByID(r.Context(), r.PathValue("providerID")); err != nil {
		writeError(w, http.StatusNotFound, "OIDC provider not found")
		return
	}
	items, err := s.Store.ListOIDCGroupRoles(r.Context(), r.PathValue("providerID"))
	if err != nil {
		writeStoreError(w, "could not load group mappings")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) deleteOIDCGroupRole(w http.ResponseWriter, r *http.Request) {
	providerID := r.PathValue("providerID")
	group, workspaceID := r.URL.Query().Get("group"), r.URL.Query().Get("workspaceId")
	if group == "" || workspaceID == "" {
		writeError(w, http.StatusBadRequest, "group and workspaceId are required")
		return
	}
	if err := s.Store.DeleteOIDCGroupRole(r.Context(), currentUser(r).ID, providerID, group, workspaceID); err != nil {
		if errors.Is(err, store.ErrOIDCGroupRoleNotFound) {
			writeError(w, http.StatusNotFound, "group mapping not found")
		} else {
			writeStoreError(w, "could not remove group mapping")
		}
		return
	}
	_ = s.Store.Audit(r.Context(), currentUser(r).ID, "oidc_group_role.deleted", "oidc_provider", providerID, map[string]string{"group": group, "workspaceId": workspaceID})
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) addOIDCGroupRole(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Group       string `json:"group"`
		WorkspaceID string `json:"workspaceId"`
		Role        string `json:"role"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	input.Group = strings.TrimSpace(input.Group)
	if input.Group == "" || len(input.Group) > 256 || input.WorkspaceID == "" || !validRole(input.Role) {
		writeError(w, http.StatusBadRequest, "group, workspaceId, and a valid role are required")
		return
	}
	if err := s.Store.AddOIDCGroupRole(r.Context(), currentUser(r).ID, r.PathValue("providerID"), input.Group, input.WorkspaceID, input.Role); err != nil {
		writeError(w, http.StatusBadRequest, "could not add group mapping")
		return
	}
	_ = s.Store.Audit(r.Context(), currentUser(r).ID, "oidc_group_role.created", "oidc_provider", r.PathValue("providerID"), map[string]string{"group": input.Group, "workspaceId": input.WorkspaceID, "role": input.Role})
	writeJSON(w, http.StatusCreated, map[string]string{"group": input.Group, "workspaceId": input.WorkspaceID, "role": input.Role})
}

// accessTokenClaimValues reads the group claim from the access token when it
// is a JWT signed by the provider and issued to this client. Opaque tokens and
// tokens that fail verification add nothing.
func (s *Server) accessTokenClaimValues(ctx context.Context, issuer *oidc.Provider, provider store.OIDCProvider, accessToken string) []string {
	if strings.Count(accessToken, ".") != 2 {
		return nil
	}
	token, err := issuer.Verifier(&oidc.Config{SkipClientIDCheck: true}).Verify(ctx, accessToken)
	if err != nil {
		s.Logger.Debug("OIDC access token not used for groups", "providerId", provider.ID, "error", err)
		return nil
	}
	var raw map[string]json.RawMessage
	if err := token.Claims(&raw); err != nil {
		return nil
	}
	var azp string
	_ = json.Unmarshal(raw["azp"], &azp)
	if azp != provider.ClientID && !slices.Contains(token.Audience, provider.ClientID) {
		return nil
	}
	value := claimAt(raw, provider.GroupsClaim)
	values, err := validOIDCClaim(value)
	if err != nil {
		s.Logger.Warn("OIDC access token group claim ignored", "providerId", provider.ID, "claim", provider.GroupsClaim, "reason", err.Error(), "jsonType", jsonKind(value))
		return nil
	}
	return values
}

// claimAt follows a dot path such as realm_access.roles through nested claim
// objects. A key may itself contain dots (Keycloak client IDs often do, as in
// resource_access.my.app.roles), so an exact key wins, then the longest prefix
// that names an object.
func claimAt(raw map[string]json.RawMessage, path string) json.RawMessage {
	if value, ok := raw[path]; ok {
		return value
	}
	parts := strings.Split(path, ".")
	for i := len(parts) - 1; i >= 1; i-- {
		value, ok := raw[strings.Join(parts[:i], ".")]
		if !ok {
			continue
		}
		var nested map[string]json.RawMessage
		if json.Unmarshal(value, &nested) != nil {
			continue
		}
		if found := claimAt(nested, strings.Join(parts[i:], ".")); found != nil {
			return found
		}
	}
	return nil
}

func mergeClaimValues(values, more []string) []string {
	for _, value := range more {
		if !slices.Contains(values, value) {
			values = append(values, value)
		}
	}
	return values
}

func validOIDCClaim(raw json.RawMessage) ([]string, error) {
	var values []string
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return values, nil
	}
	if strings.HasPrefix(trimmed, `"`) {
		// Some providers send a lone group as a string instead of a one-item array.
		var single string
		if err := json.Unmarshal(raw, &single); err != nil {
			return nil, errors.New("OIDC group claim is not a valid string")
		}
		values = []string{single}
	} else if err := json.Unmarshal(raw, &values); err != nil {
		return nil, errors.New("OIDC group claim must be a string or an array of strings")
	}
	if len(values) > 200 {
		return nil, errors.New("OIDC group claim contains too many entries")
	}
	for _, value := range values {
		if value == "" || len(value) > 256 {
			return nil, errors.New("OIDC group claim contains an invalid entry")
		}
	}
	return values, nil
}

// jsonKind names the JSON type of a raw value for diagnostics without exposing its content.
func jsonKind(raw json.RawMessage) string {
	trimmed := strings.TrimSpace(string(raw))
	switch {
	case trimmed == "":
		return "missing"
	case trimmed == "null":
		return "null"
	case strings.HasPrefix(trimmed, "["):
		return "array"
	case strings.HasPrefix(trimmed, "{"):
		return "object"
	case strings.HasPrefix(trimmed, `"`):
		return "string"
	default:
		return "scalar"
	}
}
