package jenkins

import (
	"context"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strings"

	"harbor/internal/model"
)

type discoverJobItem struct {
	Class              string             `json:"_class"`
	Name               string             `json:"name"`
	FullName           string             `json:"fullName"`
	URL                string             `json:"url"`
	Jobs               []discoverJobItem  `json:"jobs"`
	DownstreamProjects []discoverJobLink  `json:"downstreamProjects"`
	UpstreamProjects   []discoverJobLink  `json:"upstreamProjects"`
	SCM                *discoverSCMDetail `json:"scm"`
}

type discoverJobLink struct {
	Name     string `json:"name"`
	FullName string `json:"fullName"`
}

type discoverSCMDetail struct {
	UserRemoteConfigs []struct {
		URL string `json:"url"`
	} `json:"userRemoteConfigs"`
}

type discoverView struct {
	Name string            `json:"name"`
	URL  string            `json:"url"`
	Jobs []discoverJobLink `json:"jobs"`
}

var (
	reQualifiedDev  = regexp.MustCompile(`(?i)[-_](dev\d+)[-_]deploy(?:[-_]to)?[-_]dev$`)
	reFeatureDeploy = regexp.MustCompile(`(?i)[-_](feature|feat)[-_]deploy(?:[-_]to)?[-_]([a-z0-9]+)$`)
	reDeployToEnv   = regexp.MustCompile(`(?i)(?:^|[-_])deploy[-_](?:to[-_])?([a-z0-9]+)$`)
	reTrailingEnv   = regexp.MustCompile(`(?i)[-_](dev\d*|staging|stage|qa|uat|prod|production)$`)
	reNonAlnumToken = regexp.MustCompile(`[^a-z0-9]+`)
)

func repoNameSlug(repo string) string {
	trimmed := strings.Trim(strings.TrimSpace(repo), "/")
	if idx := strings.LastIndex(trimmed, "/"); idx >= 0 {
		trimmed = trimmed[idx+1:]
	}
	return strings.TrimSuffix(strings.ToLower(trimmed), ".git")
}

func normalizeToken(s string) string {
	return reNonAlnumToken.ReplaceAllString(strings.ToLower(s), "")
}

func scmMatchesRepo(item discoverJobItem, fullRepo, baseName string) bool {
	if item.SCM == nil {
		return false
	}
	wantFull := strings.ToLower(strings.TrimSpace(fullRepo))
	wantBase := strings.ToLower(baseName)
	for _, cfg := range item.SCM.UserRemoteConfigs {
		u := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(cfg.URL), ".git"))
		if u == "" {
			continue
		}
		if wantFull != "" && strings.Contains(u, wantFull) {
			return true
		}
		if wantBase != "" && (strings.HasSuffix(u, "/"+wantBase) || strings.HasSuffix(u, ":"+wantBase)) {
			return true
		}
	}
	return false
}

func isIgnoredNonDeployJob(lowName string) bool {
	for _, skip := range []string{"reindex", "cleanup", "destroy", "rollback", "seed", "backup"} {
		if strings.Contains(lowName, skip) {
			return true
		}
	}
	return false
}

func extractDeployEnv(fullPath string) (string, bool) {
	base := path.Base(strings.TrimSpace(fullPath))
	low := strings.ToLower(base)
	if isIgnoredNonDeployJob(low) || !strings.Contains(low, "deploy") {
		return "", false
	}
	if m := reQualifiedDev.FindStringSubmatch(low); len(m) == 2 {
		return m[1], true
	}
	if m := reFeatureDeploy.FindStringSubmatch(low); len(m) == 3 {
		return "feature-" + m[2], true
	}
	if m := reDeployToEnv.FindStringSubmatch(low); len(m) == 2 {
		return m[1], true
	}
	if m := reTrailingEnv.FindStringSubmatch(low); len(m) == 2 {
		return m[1], true
	}
	return "dev", true
}

func isArtifactJob(fullPath string) bool {
	low := strings.ToLower(path.Base(fullPath))
	return strings.Contains(low, "artifact") || (strings.Contains(low, "build") && !strings.Contains(low, "deploy"))
}

func linkPath(l discoverJobLink) string {
	if strings.TrimSpace(l.FullName) != "" {
		return strings.Trim(strings.TrimSpace(l.FullName), "/")
	}
	return strings.Trim(strings.TrimSpace(l.Name), "/")
}

// DiscoverMappings scans Jenkins jobs and views to infer repo -> environment deploy & artifact mappings.
func (c *Client) DiscoverMappings(ctx context.Context, repos []string) (model.JenkinsDiscoverResult, error) {
	tree := "jobs[name,fullName,url,_class,downstreamProjects[name,fullName],upstreamProjects[name,fullName],scm[userRemoteConfigs[url]],jobs[name,fullName,url,_class,downstreamProjects[name,fullName],upstreamProjects[name,fullName],scm[userRemoteConfigs[url]]]]," +
		"views[name,url,jobs[name,fullName]]"

	var root struct {
		Jobs  []discoverJobItem `json:"jobs"`
		Views []discoverView    `json:"views"`
	}
	if err := c.getJSON(ctx, c.baseURL+"/api/json?tree="+url.QueryEscape(tree), &root); err != nil {
		return model.JenkinsDiscoverResult{}, err
	}

	flat := make([]discoverJobItem, 0, len(root.Jobs))
	var walk func(prefix string, items []discoverJobItem)
	walk = func(prefix string, items []discoverJobItem) {
		for _, it := range items {
			full := strings.Trim(strings.TrimSpace(it.FullName), "/")
			if full == "" {
				if prefix != "" {
					full = prefix + "/" + it.Name
				} else {
					full = it.Name
				}
			}
			it.FullName = full
			if len(it.Jobs) > 0 || isFolderClass(it.Class) {
				walk(full, it.Jobs)
				continue
			}
			flat = append(flat, it)
		}
	}
	walk("", root.Jobs)

	byFull := make(map[string]discoverJobItem, len(flat))
	reverseDownstream := make(map[string][]string)
	for _, it := range flat {
		lowKey := strings.ToLower(it.FullName)
		byFull[lowKey] = it
		for _, ds := range it.DownstreamProjects {
			dsPath := strings.ToLower(linkPath(ds))
			if dsPath != "" {
				reverseDownstream[dsPath] = append(reverseDownstream[dsPath], it.FullName)
			}
		}
	}
	for k, srcs := range reverseDownstream {
		sort.Strings(srcs)
		reverseDownstream[k] = srcs
	}

	jobsInViewByJob := make(map[string][]string)
	viewRepoJobs := make(map[string][]string)
	viewByJob := make(map[string]string)
	viewByBase := make(map[string]string)

	preferPipelineView := func(existing, candidate string) bool {
		if existing == "" {
			return true
		}
		candPipe := strings.Contains(strings.ToLower(candidate), "pipeline")
		existPipe := strings.Contains(strings.ToLower(existing), "pipeline")
		return candPipe && !existPipe
	}

	for _, v := range root.Views {
		vName := strings.TrimSpace(v.Name)
		if vName == "" || strings.EqualFold(vName, "all") {
			continue
		}
		var names []string
		for _, j := range v.Jobs {
			jp := linkPath(j)
			if jp != "" {
				names = append(names, jp)
				lowJP := strings.ToLower(jp)
				if preferPipelineView(viewByJob[lowJP], vName) {
					viewByJob[lowJP] = vName
				}
			}
		}
		for _, jp := range names {
			jobsInViewByJob[strings.ToLower(jp)] = append(jobsInViewByJob[strings.ToLower(jp)], names...)
		}
		vNorm := normalizeToken(vName)
		if vNorm != "" {
			viewRepoJobs[vNorm] = append(viewRepoJobs[vNorm], names...)
		}
		baseView := strings.TrimSuffix(strings.ToLower(vName), "pipeline")
		baseView = strings.TrimRight(baseView, "-_ ")
		if bKey := normalizeToken(baseView); bKey != "" {
			if preferPipelineView(viewByBase[bKey], vName) {
				viewByBase[bKey] = vName
			}
		}
	}

	findPipelineViewName := func(deployPath, buildPath string) string {
		if vn := viewByJob[strings.ToLower(deployPath)]; vn != "" {
			return vn
		}
		if buildPath != "" {
			if vn := viewByJob[strings.ToLower(buildPath)]; vn != "" {
				return vn
			}
			lowBuild := strings.ToLower(path.Base(strings.TrimSpace(buildPath)))
			for _, suffix := range []string{"-branch-artifact", "_branch_artifact", "-artifact", "_artifact", "-build", "_build"} {
				if strings.HasSuffix(lowBuild, suffix) {
					stripped := strings.TrimSuffix(lowBuild, suffix)
					if vn := viewByBase[normalizeToken(stripped)]; vn != "" {
						return vn
					}
					break
				}
			}
			if vn := viewByBase[normalizeToken(lowBuild)]; vn != "" {
				return vn
			}
		}
		return ""
	}

	result := model.JenkinsDiscoverResult{
		RepoJobs: make(map[string][]model.JenkinsJobMapping),
	}

	for _, repo := range repos {
		repoTrim := strings.TrimSpace(repo)
		if repoTrim == "" {
			continue
		}
		base := repoNameSlug(repoTrim)
		baseNorm := normalizeToken(base)
		if baseNorm == "" {
			continue
		}

		matchedMap := make(map[string]discoverJobItem)
		for _, it := range flat {
			if scmMatchesRepo(it, repoTrim, base) {
				matchedMap[strings.ToLower(it.FullName)] = it
				continue
			}
			if strings.Contains(normalizeToken(it.FullName), baseNorm) {
				matchedMap[strings.ToLower(it.FullName)] = it
			}
		}
		for viewNorm, jobPaths := range viewRepoJobs {
			if strings.Contains(viewNorm, baseNorm) {
				for _, jp := range jobPaths {
					if it, ok := byFull[strings.ToLower(jp)]; ok {
						matchedMap[strings.ToLower(jp)] = it
					}
				}
			}
		}

		var artifactCandidates []string
		for _, it := range matchedMap {
			if isArtifactJob(it.FullName) {
				artifactCandidates = append(artifactCandidates, it.FullName)
			}
		}
		sort.Strings(artifactCandidates)

		findUpstreamArtifact := func(deployItem discoverJobItem) string {
			for _, up := range deployItem.UpstreamProjects {
				upPath := linkPath(up)
				if upPath != "" && isArtifactJob(upPath) {
					return upPath
				}
			}
			if srcs := reverseDownstream[strings.ToLower(deployItem.FullName)]; len(srcs) > 0 {
				for _, s := range srcs {
					if isArtifactJob(s) {
						return s
					}
				}
			}
			if siblings := jobsInViewByJob[strings.ToLower(deployItem.FullName)]; len(siblings) > 0 {
				for _, sib := range siblings {
					if !strings.EqualFold(sib, deployItem.FullName) && isArtifactJob(sib) {
						return sib
					}
				}
			}
			if len(artifactCandidates) > 0 {
				return artifactCandidates[0]
			}
			return ""
		}

		var mappings []model.JenkinsJobMapping
		seenEnvJob := make(map[string]struct{})
		for _, it := range matchedMap {
			env, ok := extractDeployEnv(it.FullName)
			if !ok {
				continue
			}
			key := strings.ToLower(env) + "|" + strings.ToLower(it.FullName)
			if _, dup := seenEnvJob[key]; dup {
				continue
			}
			seenEnvJob[key] = struct{}{}

			buildPath := findUpstreamArtifact(it)
			mappings = append(mappings, model.JenkinsJobMapping{
				Environment:  env,
				JobPath:      it.FullName,
				BuildJobPath: buildPath,
				PipelineName: findPipelineViewName(it.FullName, buildPath),
				Protected:    env == "prod" || env == "production",
			})
		}

		sort.Slice(mappings, func(i, j int) bool {
			if mappings[i].Environment != mappings[j].Environment {
				return mappings[i].Environment < mappings[j].Environment
			}
			return mappings[i].JobPath < mappings[j].JobPath
		})

		if len(mappings) > 0 {
			result.RepoJobs[repoTrim] = mappings
			result.MatchedCount += len(mappings)
		}
	}

	return result, nil
}
