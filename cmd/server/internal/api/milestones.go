package api

import (
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/appthrust/tracker/cmd/server/internal/store"
)

func (a *API) projectMilestones(s *request) (any, int, error) {
	list, err := s.tx.Milestones(s.r.PathValue("id"))
	return items[domain.Milestone]{list}, 200, err
}

func (a *API) milestoneCreate(s *request) (any, int, error) {
	var input store.MilestoneCreate
	if err := decode(s, &input, "targetDate"); err != nil {
		return nil, 0, err
	}
	item, err := s.tx.CreateMilestone(s.r.PathValue("id"), input, s.actor)
	return item, 201, err
}

func (a *API) milestonePatch(s *request) (any, int, error) {
	var input store.MilestonePatch
	if err := decode(s, &input, "targetDate"); err != nil {
		return nil, 0, err
	}
	item, err := s.tx.PatchMilestone(s.r.PathValue("id"), s.r.PathValue("milestoneId"), input, s.actor)
	return item, 200, err
}

func (a *API) milestoneDelete(s *request) (any, int, error) {
	return nil, 204, s.tx.DeleteMilestone(s.r.PathValue("id"), s.r.PathValue("milestoneId"), s.actor)
}
