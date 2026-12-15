import { describe, expect, it } from 'vitest'

import { buildCategorySlices } from './category-slices'

const cat = (id: string, actual: number) => ({
  category_id: id, category_name: id, category_color: '#123456', actual,
})

describe('buildCategorySlices', () => {
  it('gives each category its share of the total, largest first', () => {
    const slices = buildCategorySlices([cat('a', 100), cat('b', 300)], 'Others')
    expect(slices.map((s) => [s.key, s.percent])).toEqual([['b', 75], ['a', 25]])
  })

  it('leaves out categories with nothing spent', () => {
    const slices = buildCategorySlices([cat('a', 50), cat('b', 0), cat('c', -10)], 'Others')
    expect(slices.map((s) => s.key)).toEqual(['a'])
  })

  it('folds the tail into Others past seven slices', () => {
    const many = Array.from({ length: 10 }, (_, i) => cat(`c${i}`, 100 - i))
    const slices = buildCategorySlices(many, 'Others')
    expect(slices).toHaveLength(7)
    const others = slices.at(-1)!
    expect(others.name).toBe('Others')
    expect(others.categoryIds).toEqual(['c6', 'c7', 'c8', 'c9'])
    expect(others.value).toBe(94 + 93 + 92 + 91)
    expect(slices.reduce((sum, s) => sum + s.percent, 0)).toBeCloseTo(100)
  })

  it('is empty when nothing was spent', () => {
    expect(buildCategorySlices([cat('a', 0)], 'Others')).toEqual([])
  })
})
