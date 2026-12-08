package store

import (
	"context"
	"encoding/json"
	"time"

	"github.com/justlab/justcd/services/backend/internal/core"
)

// Deployment is one finished sync or rollback run, as a rollout history entry:
// the revision it deployed, what it changed and how it can be restored.
type Deployment struct {
	OperationID string `json:"operationId"`
	PlanID      string `json:"planId,omitempty"`
	Type        string `json:"type"`
	Status      string `json:"status"`
	Message     string `json:"message"`
	ActorID     string `json:"actorId,omitempty"`
	// ActorName is the display name or email of the actor, also for people outside the workspace.
	ActorName  string     `json:"actorName,omitempty"`
	Revision   string     `json:"revision,omitempty"`
	StartedAt  time.Time  `json:"startedAt"`
	FinishedAt *time.Time `json:"finishedAt,omitempty"`
	ErrorCode  string     `json:"errorCode,omitempty"`
	// Creates, Updates and Deletes count the reviewed changes the run applied.
	Creates int `json:"creates"`
	Updates int `json:"updates"`
	Deletes int `json:"deletes"`
	// ResourceCount is the number of resources in the deployed state snapshot.
	ResourceCount int `json:"resourceCount"`
	// RollbackTargetID restores the state this run produced (successful runs only).
	RollbackTargetID string `json:"rollbackTargetId,omitempty"`
	// CheckpointID restores the state before this run (failed runs with a checkpoint).
	CheckpointID string `json:"checkpointId,omitempty"`
	// RollbackRevision is the revision a rollback run restored.
	RollbackRevision string          `json:"rollbackRevision,omitempty"`
	Trigger          *GitPushTrigger `json:"trigger,omitempty"`
	// FailedResources counts resources that ended failed in this run.
	FailedResources int `json:"failedResources"`
	// Verification says whether a successful run became healthy afterwards.
	Verification *RolloutVerification `json:"verification,omitempty"`
	// nextStartedAt bounds the verification: the next operation of the application.
	nextStartedAt *time.Time
}

// ListDeployments returns finished sync and rollback runs, newest first.
func (s *Store) ListDeployments(ctx context.Context, applicationID string, limit, offset int) ([]Deployment, int, error) {
	var total int
	if err := s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM operations WHERE application_id=$1 AND operation_type IN ('sync','rollback') AND status IN ('succeeded','failed','cancelled')`, applicationID).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT o.id,COALESCE(o.plan_id,''),o.operation_type,o.status,o.message,COALESCE(o.actor_id,''),o.started_at,o.finished_at,o.error_code,o.progress,
 COALESCE(p.revision,''),COALESCE(p.changes,'[]'::jsonb),p.rollback_target,p.trigger_info,
 COALESCE(s.id,''),COALESCE(s.resource_count,0),COALESCE(s.revision,''),
 CASE WHEN o.status='failed' THEN COALESCE(o.rollback_checkpoint_id,'') ELSE '' END,
 COALESCE(NULLIF(u.display_name,''),u.email,''),
 (SELECT MIN(n.started_at) FROM operations n WHERE n.application_id=o.application_id AND n.started_at>o.started_at)
 FROM operations o
 LEFT JOIN users u ON u.id=o.actor_id
 LEFT JOIN plans p ON p.id=o.plan_id
 LEFT JOIN LATERAL (SELECT id,resource_count,revision FROM rollback_snapshots WHERE operation_id=o.id AND kind='successful_sync' ORDER BY created_at DESC LIMIT 1) s ON o.status='succeeded'
 WHERE o.application_id=$1 AND o.operation_type IN ('sync','rollback') AND o.status IN ('succeeded','failed','cancelled')
 ORDER BY o.started_at DESC,o.id DESC LIMIT $2 OFFSET $3`, applicationID, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := make([]Deployment, 0)
	for rows.Next() {
		var item Deployment
		var progress, changes, rollbackTarget, trigger []byte
		var snapshotRevision string
		if err := rows.Scan(&item.OperationID, &item.PlanID, &item.Type, &item.Status, &item.Message, &item.ActorID, &item.StartedAt, &item.FinishedAt, &item.ErrorCode, &progress,
			&item.Revision, &changes, &rollbackTarget, &trigger, &item.RollbackTargetID, &item.ResourceCount, &snapshotRevision, &item.CheckpointID, &item.ActorName, &item.nextStartedAt); err != nil {
			return nil, 0, err
		}
		if item.Revision == "" {
			item.Revision = snapshotRevision
		}
		var kinds []struct {
			Kind string `json:"kind"`
		}
		if err := json.Unmarshal(changes, &kinds); err != nil {
			return nil, 0, err
		}
		for _, change := range kinds {
			switch change.Kind {
			case "create":
				item.Creates++
			case "update":
				item.Updates++
			case "delete":
				item.Deletes++
			}
		}
		if len(rollbackTarget) > 0 && string(rollbackTarget) != "null" {
			var target struct {
				Revision string `json:"revision"`
			}
			if err := json.Unmarshal(rollbackTarget, &target); err != nil {
				return nil, 0, err
			}
			item.RollbackRevision = target.Revision
		}
		if len(trigger) > 0 && string(trigger) != "null" {
			item.Trigger = &GitPushTrigger{}
			if err := json.Unmarshal(trigger, item.Trigger); err != nil {
				return nil, 0, err
			}
		}
		var parsed OperationProgress
		if len(progress) > 0 && json.Unmarshal(progress, &parsed) == nil {
			for _, resource := range parsed.Resources {
				if resource.Status == "failed" {
					item.FailedResources++
				}
			}
		}
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	if err := s.verifyDeployments(ctx, applicationID, out, time.Now()); err != nil {
		return nil, 0, err
	}
	return out, total, nil
}

// verifyDeployments adds a rollout verification to every successful run, from its
// health gate when the application declares one, else from the health history.
func (s *Store) verifyDeployments(ctx context.Context, applicationID string, items []Deployment, now time.Time) error {
	if len(items) == 0 {
		return nil
	}
	gates := map[string]*gateVerdict{}
	rows, err := s.DB.QueryContext(ctx, `SELECT operation_id,status,message,finished_at FROM health_gate_checks WHERE application_id=$1 AND started_at>=$2`, applicationID, items[len(items)-1].StartedAt)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id string
		gate := &gateVerdict{}
		if err := rows.Scan(&id, &gate.Status, &gate.Message, &gate.FinishedAt); err != nil {
			rows.Close()
			return err
		}
		gates[id] = gate
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	// At most 100 transitions are kept per application; older rollouts may have none left.
	transitions, err := s.ApplicationHealthTransitions(ctx, applicationID, 100)
	if err != nil {
		return err
	}
	for i, j := 0, len(transitions)-1; i < j; i, j = i+1, j-1 {
		transitions[i], transitions[j] = transitions[j], transitions[i]
	}
	for i := range items {
		item := &items[i]
		if item.Status != "succeeded" {
			continue
		}
		finished := item.StartedAt
		if item.FinishedAt != nil {
			finished = *item.FinishedAt
		}
		item.Verification = verifyRollout(finished, item.nextStartedAt, now, transitions, gates[item.OperationID])
	}
	return nil
}

// DeploymentChange is one resource change a run applied, without its manifests:
// the diff stays with the plan.
type DeploymentChange struct {
	Kind         string        `json:"kind"`
	Identity     core.Identity `json:"identity"`
	ChangedPaths []string      `json:"changedPaths,omitempty"`
	Takeover     bool          `json:"takeover,omitempty"`
}

// DeploymentDetail is what one finished run rolled out: the reviewed changes and
// each resource's result.
type DeploymentDetail struct {
	Changes   []DeploymentChange `json:"changes"`
	Resources []ResourceProgress `json:"resources"`
}

// DeploymentDetailByOperation returns the changes and resource results of one
// finished sync or rollback run of the application. sql.ErrNoRows when it is not one.
func (s *Store) DeploymentDetailByOperation(ctx context.Context, applicationID, operationID string) (DeploymentDetail, error) {
	var changes, progress []byte
	err := s.DB.QueryRowContext(ctx, `SELECT COALESCE(p.changes,'[]'::jsonb),o.progress FROM operations o LEFT JOIN plans p ON p.id=o.plan_id
 WHERE o.id=$1 AND o.application_id=$2 AND o.operation_type IN ('sync','rollback') AND o.status IN ('succeeded','failed','cancelled')`, operationID, applicationID).Scan(&changes, &progress)
	if err != nil {
		return DeploymentDetail{}, err
	}
	detail := DeploymentDetail{Changes: make([]DeploymentChange, 0), Resources: make([]ResourceProgress, 0)}
	if err := json.Unmarshal(changes, &detail.Changes); err != nil {
		return DeploymentDetail{}, err
	}
	var parsed OperationProgress
	if len(progress) > 0 && json.Unmarshal(progress, &parsed) == nil && parsed.Resources != nil {
		detail.Resources = parsed.Resources
	}
	return detail, nil
}
