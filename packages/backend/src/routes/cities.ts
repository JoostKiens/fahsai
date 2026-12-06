import type { FastifyInstance } from 'fastify';
import { Type, TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { WHO_PM25_24H_UGM3 } from '@thailand-aq/consts';
import { AppError } from '../lib/app-error.js';
import { buildCityIndex } from '../lib/buildCityIndex.js';
import { buildCityPage } from '../lib/buildCityPage.js';
import { CITIES } from '../data/cities.js';
import { CityIndexSchema, CityListItemSchema, CityPageSchema } from '../schemas/city.js';
import { errorResponses } from '../schemas/common.js';

export function citiesRoutes(app: FastifyInstance): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();

  typed.get(
    '/cities',
    {
      schema: {
        summary: 'List the cities that have a page, with the figure each page headlines',
        description:
          'Each city’s pm25 and band are what its page headlines: the mean of the last 24 h of hourly blends, otherwise the day’s figure. complete is false when a city’s figure could not be read; that city then has pm25 null. With figures=false: only { data: [{ slug, name, country }] }, with no database read.',
        tags: ['cities'],
        querystring: Type.Object({
          figures: Type.Optional(
            Type.Boolean({ description: 'false: the names only, answered at once. Default true.' }),
          ),
        }),
        response: {
          200: Type.Union([CityIndexSchema, Type.Object({ data: Type.Array(CityListItemSchema) })]),
          ...errorResponses(),
        },
      },
    },
    async (req, reply) => {
      // search and the sitemap need only the names, and must not wait on a cold build
      if (req.query.figures === false) {
        return reply
          .header('Cache-Control', 'public, max-age=300')
          .send({ data: CITIES.map(({ slug, name, country }) => ({ slug, name, country })) });
      }
      const index = await buildCityIndex();
      return reply
        .header('Cache-Control', index.complete ? 'public, max-age=300' : 'no-store')
        .send(index);
    },
  );

  typed.get(
    '/cities/:slug',
    {
      schema: {
        summary: 'A city’s air quality for the newest complete day',
        description: `The city's figure for one Bangkok day (date), a seven-day trend, the stations within radiusKm of the city centre, and nearby cities. A day's figure is the mean of its hourly blends of stations and CAMS when at least 18 hours with stations are stored, never better than the stations' own band; otherwise the median of the stations' daily means. pm25Source says which. pm25 is null when neither has a value. whoMultiple is pm25 over the WHO 24-hour guideline (${WHO_PM25_24H_UGM3} µg/m³).`,
        tags: ['cities'],
        params: Type.Object({ slug: Type.String() }),
        response: { 200: CityPageSchema, ...errorResponses(404) },
      },
    },
    async (req, reply) => {
      const page = await buildCityPage(req.params.slug);
      if (page === null) {
        throw new AppError({ code: 'not_found', message: `No city called ${req.params.slug}` });
      }
      return reply.header('Cache-Control', 'public, max-age=300').send(page);
    },
  );
}
