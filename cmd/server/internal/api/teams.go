package api

import (
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/appthrust/tracker/cmd/server/internal/store"
)

func (a *API) teamList(s *request) (any, int, error) {
	list, err := s.tx.Teams(s.actor.Sub)
	return items[domain.Team]{list}, 200, err
}

func (a *API) teamMembers(s *request) (any, int, error) {
	list, err := s.tx.TeamMembers(s.r.PathValue("id"))
	return items[domain.Person]{list}, 200, err
}

func (a *API) teamCreate(s *request) (any, int, error) {
	var input store.TeamCreate
	if err := decode(s, &input); err != nil {
		return nil, 0, err
	}
	item, err := s.tx.CreateTeam(input, s.actor)
	return item, 201, err
}

func (a *API) teamPatch(s *request) (any, int, error) {
	var input store.TeamPatch
	if err := decode(s, &input); err != nil {
		return nil, 0, err
	}
	item, err := s.tx.PatchTeam(s.r.PathValue("id"), input, s.actor)
	return item, 200, err
}

func (a *API) teamMembership(s *request) (any, int, error) {
	var input struct {
		Joined *bool `json:"joined"`
	}
	if err := decode(s, &input); err != nil {
		return nil, 0, err
	}
	if input.Joined == nil {
		return nil, 0, invalid("joined is required")
	}
	item, err := s.tx.SetTeamMembership(s.r.PathValue("id"), *input.Joined, s.actor)
	return item, 200, err
}
