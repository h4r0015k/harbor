package store

import (
	"errors"
	"testing"

	"harbor/internal/model"
)

func TestParentChildLifecycle(t *testing.T) {
	st, err := New("")
	if err != nil {
		t.Fatalf("New store: %v", err)
	}

	parent, err := st.CreateAgent(model.CreateAgentInput{
		Name: "Epic Parent",
		Cwd:  "/tmp",
	})
	if err != nil {
		t.Fatalf("create parent: %v", err)
	}

	// Spawning a child from parent links directly.
	child1, err := st.CreateAgent(model.CreateAgentInput{
		ParentID: parent.ID,
		Name:     "Child 1",
		Cwd:      "/tmp",
	})
	if err != nil {
		t.Fatalf("create child1: %v", err)
	}
	if child1.ParentID != parent.ID {
		t.Fatalf("expected child1.ParentID=%q, got %q", parent.ID, child1.ParentID)
	}

	// Spawning from a child normalizes to the top-level parent (max 1 level deep).
	grandChild, err := st.CreateAgent(model.CreateAgentInput{
		ParentID: child1.ID,
		Name:     "Grandchild Normalized",
		Cwd:      "/tmp",
	})
	if err != nil {
		t.Fatalf("create grandChild: %v", err)
	}
	if grandChild.ParentID != parent.ID {
		t.Fatalf("expected normalized ParentID=%q, got %q", parent.ID, grandChild.ParentID)
	}

	// Spawning with missing parent fails with ErrInvalidInput.
	if _, err := st.CreateAgent(model.CreateAgentInput{
		ParentID: "agent-missing",
		Name:     "Orphan",
		Cwd:      "/tmp",
	}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput for missing parent, got %v", err)
	}

	// Self-parenting is rejected.
	if _, err := st.UpdateAgent(parent.ID, model.UpdateAgentInput{
		ParentID: &parent.ID,
	}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput for self-parenting, got %v", err)
	}

	// Linking an existing standalone parent under another parent reparents its children too.
	epicB, err := st.CreateAgent(model.CreateAgentInput{
		Name: "Epic B",
		Cwd:  "/tmp",
	})
	if err != nil {
		t.Fatalf("create epicB: %v", err)
	}
	updatedParent, err := st.UpdateAgent(parent.ID, model.UpdateAgentInput{
		ParentID: &epicB.ID,
	})
	if err != nil {
		t.Fatalf("reparent parent under epicB: %v", err)
	}
	if updatedParent.ParentID != epicB.ID {
		t.Fatalf("expected parent.ParentID=%q, got %q", epicB.ID, updatedParent.ParentID)
	}
	gotChild1, ok := st.GetAgent(child1.ID)
	if !ok || gotChild1.ParentID != epicB.ID {
		t.Fatalf("expected child1 reparented to %q, got %q (ok=%v)", epicB.ID, gotChild1.ParentID, ok)
	}

	// Unlinking clears ParentID.
	empty := ""
	unlinked, err := st.UpdateAgent(parent.ID, model.UpdateAgentInput{
		ParentID: &empty,
	})
	if err != nil {
		t.Fatalf("unlink parent: %v", err)
	}
	if unlinked.ParentID != "" {
		t.Fatalf("expected unlinked ParentID empty, got %q", unlinked.ParentID)
	}

	// Deleting a parent promotes its children back to top-level.
	if err := st.DeleteAgent(epicB.ID); err != nil {
		t.Fatalf("delete epicB: %v", err)
	}
	promotedChild1, ok := st.GetAgent(child1.ID)
	if !ok || promotedChild1.ParentID != "" {
		t.Fatalf("expected child1 promoted to top-level on parent delete, got %q (ok=%v)", promotedChild1.ParentID, ok)
	}
	promotedGrand, ok := st.GetAgent(grandChild.ID)
	if !ok || promotedGrand.ParentID != "" {
		t.Fatalf("expected grandChild promoted to top-level on epicB delete, got %q (ok=%v)", promotedGrand.ParentID, ok)
	}
}
