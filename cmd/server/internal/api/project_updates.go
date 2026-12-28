package api

import (
	"strconv"

	"github.com/appthrust/tracker/cmd/server/internal/store"
)

func (a *API) projectUpdates(s *request) (any, int, error) {
	query := s.r.URL.Query()
	limit := 20
	if query.Has("limit") {
		var err error
		limit, err = strconv.Atoi(query.Get("limit"))
		if err != nil {
			return nil, 0, invalid("Limit must be between 1 and 100")
		}
	}
	page, err := s.tx.ProjectUpdates(s.r.PathValue("id"), query.Get("cursor"), limit)
	return page, 200, err
}

func (a *API) projectPostUpdate(s *request) (any, int, error) {
	var input store.ProjectUpdateCreate
	if err := decode(s, &input); err != nil {
		return nil, 0, err
	}
	item, err := s.tx.PostProjectUpdate(s.r.PathValue("id"), input, s.actor)
	return item, 201, err
}
