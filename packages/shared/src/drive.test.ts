import { describe, expect, it } from 'vitest'
import { ChangeDriveFolderBodySchema, childFolders, DriveFilesQuerySchema, folderChain, folderPath, isDriveView, subtreeIds, type DriveFolder } from './drive.ts'

const folder = (id: string, name: string, parentId: string | null): DriveFolder => ({ id, name, parentId, items: 0, counts: { videos: 0, images: 0, subfolders: 0 } })

// The seeded index (DESIGN §9.3), depth-first.
const TREE = [
  folder('root', 'My Drive', null),
  folder('northwind', 'Northwind', 'root'),
  folder('content-2025', 'Content 2025', 'northwind'),
  folder('november', 'November', 'content-2025'),
  folder('reels', 'Reels — 9×16', 'november'),
  folder('youtube-long-form', 'YouTube long-form', 'november'),
  folder('stills', 'Stills', 'november'),
  folder('october', 'October', 'content-2025'),
  folder('september', 'September', 'content-2025'),
  folder('raw-footage', 'Raw footage', 'northwind'),
  folder('brand-assets', 'Brand assets', 'northwind'),
]

describe('folder tree helpers', () => {
  it('chain and path from My Drive', () => {
    expect(folderChain(TREE, 'november').map((f) => f.id)).toEqual(['root', 'northwind', 'content-2025', 'november'])
    expect(folderPath(TREE, 'content-2025')).toBe('My Drive / Northwind / Content 2025')
    expect(folderPath(TREE, 'brand-assets')).toBe('My Drive / Northwind / Brand assets')
    expect(folderChain(TREE, 'nope')).toEqual([])
  })

  it('survives a parent cycle in a corrupt index', () => {
    const cyclic = [folder('a', 'A', 'b'), folder('b', 'B', 'a')]
    expect(folderChain(cyclic, 'a').map((f) => f.id)).toEqual(['b', 'a'])
  })

  it('subtree and direct children in index order', () => {
    expect([...subtreeIds(TREE, 'content-2025')].sort()).toEqual(['content-2025', 'november', 'october', 'reels', 'september', 'stills', 'youtube-long-form'])
    expect([...subtreeIds(TREE, 'reels')]).toEqual(['reels'])
    expect(childFolders(TREE, 'northwind').map((f) => f.id)).toEqual(['content-2025', 'raw-footage', 'brand-assets'])
  })

  it('views are not folders', () => {
    expect(['shared', 'recent', 'starred'].every(isDriveView)).toBe(true)
    expect(isDriveView('november')).toBe(false)
  })
})

describe('request schemas', () => {
  it('?ids= accepts a comma list or repeated params, drops empties, caps at 200', () => {
    expect(DriveFilesQuerySchema.parse({ ids: 'f_autumn,f_studio,' }).ids).toEqual(['f_autumn', 'f_studio'])
    expect(DriveFilesQuerySchema.parse({ ids: ['f_autumn', 'f_holiday,f_studio'] }).ids).toEqual(['f_autumn', 'f_holiday', 'f_studio'])
    expect(DriveFilesQuerySchema.parse({}).ids).toEqual([])
    expect(DriveFilesQuerySchema.safeParse({ ids: Array.from({ length: 201 }, (_, i) => `f_${i}`).join(',') }).success).toBe(false)
    expect(DriveFilesQuerySchema.safeParse({ ids: 'f_autumn,../etc' }).success).toBe(false)
  })

  it('change folder needs a folder id', () => {
    expect(ChangeDriveFolderBodySchema.safeParse({ folderId: 'november' }).success).toBe(true)
    expect(ChangeDriveFolderBodySchema.safeParse({}).success).toBe(false)
  })
})
