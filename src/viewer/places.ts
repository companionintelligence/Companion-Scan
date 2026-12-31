import type { PlaceArea, Project, ScanManifest } from '../world/types'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { escapeHtml as esc } from './html.ts'
import {
  ASSIGN_NEEDS_CONNECTION, MERGE_NEEDS_CONNECTION, assignQuestion, frameMismatchMessage, mergeQuestion, sendUnlessReferencesDiffer,
} from './frame-mismatch.ts'

/** Says why the server did not merge or move, in its own words. A refusal the person was asked about and said no to is no news. */
async function sayRefusal(answer: Response): Promise<void> {
  if (answer.ok || await frameMismatchMessage(answer) !== null) return
  const body = await answer.json().catch(() => null) as { error?: unknown } | null
  alert(typeof body?.error === 'string' ? body.error : `The server answered ${answer.status}.`)
}

export class PlacesPanel {
  private readonly root: HTMLElement
  private readonly url: (path: string) => string
  private readonly selectedScan: () => ScanManifest | null
  private readonly onChanged: () => void

  /** `url` makes a server path the URL to fetch: the editor's, which adds the server's origin and the access token. */
  constructor(root: HTMLElement, url: (path: string) => string, selectedScan: () => ScanManifest | null, onChanged: () => void) {
    this.root = root
    this.url = url
    this.selectedScan = selectedScan
    this.onChanged = onChanged
  }

  async render(): Promise<void> {
    const projects = await this.fetchProjects()
    const scan = this.selectedScan()
    this.root.innerHTML = ''

    for (const project of projects) {
      const section = document.createElement('div')
      section.className = 'ed-part'
      section.innerHTML = `
        <input class="ci-input" value="${esc(project.name)}" aria-label="Place name" />
        <div class="ed-say">Place · ${esc(project.projectId)}</div>
        <div class="ed-wrap">
          <button class="ed-btn is-line is-small" data-action="rename">Rename</button>
          <button class="ed-btn is-line is-small" data-action="delete">Delete</button>
          <button class="ed-btn is-line is-small" data-action="merge">Merge selected into this</button>
        </div>
        <div class="place-area-list"></div>
        <div class="place-floor-list"></div>
        <div class="ed-wrap">
          <button class="ed-btn is-line is-small" data-action="area">Add area</button>
          <button class="ed-btn is-line is-small" data-action="floor">Add floor</button>
          ${scan ? '<button class="ed-btn is-line is-small" data-action="assign">Assign to place</button>' : ''}
        </div>
      `
      section.querySelector<HTMLButtonElement>('[data-action="rename"]')?.addEventListener('click', async () => {
        const input = section.querySelector<HTMLInputElement>('.ci-input')
        if (!input?.value.trim()) return
        await this.putProject({ ...project, name: input.value.trim() })
      })
      section.querySelector<HTMLButtonElement>('[data-action="delete"]')?.addEventListener('click', async () => {
        const response = await fetch(this.url(`/projects/${encodeURIComponent(project.projectId)}`), { method: 'DELETE' })
        if (!response.ok) alert(await response.text())
        await this.refresh()
      })
      section.querySelector<HTMLButtonElement>('[data-action="floor"]')?.addEventListener('click', async () => {
        project.floors.push({ floorId: `floor-${Date.now()}`, name: 'New floor', level: project.floors.length, rooms: [] })
        await this.putProject(project)
      })
      section.querySelector<HTMLButtonElement>('[data-action="area"]')?.addEventListener('click', async () => {
        const name = prompt('Area name, for example Kitchen or South Wing')?.trim()
        if (!name) return
        const requestedKind = prompt('Area type: room, floor, zone, building, or outdoor', 'room')?.trim().toLowerCase()
        const allowedKinds = new Set<PlaceArea['kind']>(['room', 'floor', 'zone', 'building', 'outdoor'])
        const kind = allowedKinds.has(requestedKind as PlaceArea['kind'])
          ? requestedKind as PlaceArea['kind']
          : 'zone'
        project.areas = [
          ...(project.areas ?? []),
          {
            areaId: `area-${Date.now()}`,
            name,
            kind,
            parentAreaId: project.areas?.[0]?.areaId ?? null,
          },
        ]
        await this.putProject(project)
      })
      section.querySelector<HTMLButtonElement>('[data-action="assign"]')?.addEventListener('click', async () => {
        await this.assignScan(project, null)
      })
      section.querySelector<HTMLButtonElement>('[data-action="merge"]')?.addEventListener('click', async () => {
        const sourceProjectId = prompt('Source project id to merge into this place')
        if (!sourceProjectId) return
        // Two Places with different references are refused until the person says go on (WP-08). Not queued: a refusal is for them to read.
        const answer = await sendUnlessReferencesDiffer(
          (acceptFrameMismatch) => fetch(this.url(`/projects/${encodeURIComponent(project.projectId)}/merge`), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
            body: JSON.stringify({ sourceProjectId, ...(acceptFrameMismatch ? { acceptFrameMismatch } : {}) }),
          }),
          (message) => confirm(mergeQuestion(message)),
        )
        if (answer === null) {
          alert(MERGE_NEEDS_CONNECTION)
          return
        }
        await sayRefusal(answer)
        await this.refresh()
      })

      const areaList = section.querySelector<HTMLElement>('.place-area-list')!
      for (const area of project.areas ?? []) {
        const row = document.createElement('div')
        row.className = 'ed-say'
        const childCount = (project.areas ?? []).filter(candidate => candidate.parentAreaId === area.areaId).length
        row.innerHTML = `<strong>${esc(area.name)}</strong> · ${esc(area.kind)}${childCount ? ` · ${childCount} areas` : ''}${scan ? ` <button class="ed-btn is-line is-small" data-area="${esc(area.areaId)}">Assign scan</button>` : ''}`
        row.querySelector<HTMLButtonElement>('button')?.addEventListener('click', async () => {
          await this.assignScan(project, area.areaId)
        })
        areaList.appendChild(row)
      }

      const floorList = section.querySelector<HTMLElement>('.place-floor-list')!
      for (const floor of project.floors) {
        const row = document.createElement('div')
        row.className = 'ed-say'
        row.innerHTML = `<strong>${esc(floor.name)}</strong> · ${floor.rooms.length} rooms <button class="ed-btn is-line is-small" data-room="${esc(floor.floorId)}">Add room</button>`
        row.querySelector('button')?.addEventListener('click', async () => {
          floor.rooms.push({ roomId: `room-${Date.now()}`, name: 'New room' })
          await this.putProject(project)
        })
        floorList.appendChild(row)
      }

      this.root.appendChild(section)
    }
  }

  private async refresh(): Promise<void> {
    await this.render()
    this.onChanged()
  }

  private async fetchProjects(): Promise<Project[]> {
    const response = await fetch(this.url('/projects'))
    if (!response.ok) return []
    return await response.json() as Project[]
  }

  private async putProject(project: Project): Promise<void> {
    const response = await fetch(this.url(`/projects/${encodeURIComponent(project.projectId)}`), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      // The Place as this panel read it (TAM-7): a save someone else made since is a 409, and is not overwritten. A body
      // field, as the georeference's expectedVersion is: a shell's editor is on another origin, and CORS admits no If-Match.
      body: JSON.stringify({ ...project, expectedUpdatedAt: project.updatedAt }),
    })
    if (response.status === 409) alert('Someone else changed this Place after you opened it. Their version is shown: make your change again.')
    await this.refresh()
  }

  private async assignScan(project: Project, areaId: string | null): Promise<void> {
    const scan = this.selectedScan()
    if (!scan) return
    const area = project.areas?.find(candidate => candidate.areaId === areaId) ?? null
    // A scan measured against another Place's reference is refused until the person says go on (WP-08). Not queued.
    const answer = await sendUnlessReferencesDiffer(
      (acceptFrameMismatch) => fetch(this.url(`/projects/${encodeURIComponent(project.projectId)}/scans/${encodeURIComponent(scan.scanId)}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
        body: JSON.stringify({ floorId: area?.floorId ?? null, roomId: area?.roomId ?? null, areaId, ...(acceptFrameMismatch ? { acceptFrameMismatch } : {}) }),
      }),
      (message) => confirm(assignQuestion(message)),
    )
    if (answer === null) {
      alert(ASSIGN_NEEDS_CONNECTION)
      return
    }
    await sayRefusal(answer)
    await this.refresh()
  }
}
