// À importer EN PREMIER dans chaque fichier de test : fixe l'environnement avant le chargement de config.ts.
process.env.NODE_ENV = 'test';
process.env.TFPOOL_DATA_DIR = process.env.TFPOOL_DATA_DIR ?? '/tmp/tfpool-test-data';
