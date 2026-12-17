//go:build unit

package mongodump

// cspell:ignore oplog

import (
	"bytes"
	"io"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/mongodb/mongo-tools/common/archive"
	"github.com/mongodb/mongo-tools/common/db"
	"github.com/mongodb/mongo-tools/common/intents"
	"github.com/mongodb/mongo-tools/common/log"
	"github.com/mongodb/mongo-tools/common/options"
	"github.com/mongodb/mongo-tools/common/progress"
	"go.mongodb.org/mongo-driver/v2/bson"
)

func TestMongoDump_gravesLogger(t *testing.T) {
	const record = "skipping dump of `db.skipped`, it is excluded"
	verbosity := options.Verbosity{VLevel: log.DebugLow}
	globalOut := &bytes.Buffer{}
	log.SetWriter(globalOut)
	log.SetVerbosity(verbosity)
	t.Cleanup(func() {
		log.SetWriter(os.Stderr)
		log.SetVerbosity(nil)
	})
	instanceOut := &bytes.Buffer{}
	instance := log.NewToolLogger(verbosity)
	instance.SetWriter(instanceOut)
	excluded := &OutputOptions{ExcludedCollections: []string{"skipped"}}
	type fields struct {
		ToolOptions             *options.ToolOptions
		InputOptions            *InputOptions
		OutputOptions           *OutputOptions
		SkipUsersAndRoles       bool
		ProgressManager         progress.Manager
		SessionProvider         *db.SessionProvider
		manager                 *intents.Manager
		query                   bson.D
		oplogCollection         string
		oplogStart              bson.Timestamp
		oplogEnd                bson.Timestamp
		isMongos                bool
		isAtlasProxy            bool
		serverVersion           string
		serverVersionArray      db.Version
		authVersion             int
		archive                 *archive.Writer
		shutdownIntentsNotifier *notifier
		OutputWriter            io.Writer
		GravesLog               *log.ToolLogger
	}
	tests := []struct {
		name         string
		fields       fields
		want         log.GravesLevelLogger
		wantGlobal   bool
		wantInstance bool
	}{
		{
			name:       "the logger is unset",
			fields:     fields{OutputOptions: excluded},
			want:       log.GravesLogger(nil),
			wantGlobal: true,
		},
		{
			name:         "the logger is set",
			fields:       fields{OutputOptions: excluded, GravesLog: instance},
			want:         instance,
			wantInstance: true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			globalOut.Reset()
			instanceOut.Reset()
			x := &MongoDump{
				ToolOptions:             tt.fields.ToolOptions,
				InputOptions:            tt.fields.InputOptions,
				OutputOptions:           tt.fields.OutputOptions,
				SkipUsersAndRoles:       tt.fields.SkipUsersAndRoles,
				ProgressManager:         tt.fields.ProgressManager,
				SessionProvider:         tt.fields.SessionProvider,
				manager:                 tt.fields.manager,
				query:                   tt.fields.query,
				oplogCollection:         tt.fields.oplogCollection,
				oplogStart:              tt.fields.oplogStart,
				oplogEnd:                tt.fields.oplogEnd,
				isMongos:                tt.fields.isMongos,
				isAtlasProxy:            tt.fields.isAtlasProxy,
				serverVersion:           tt.fields.serverVersion,
				serverVersionArray:      tt.fields.serverVersionArray,
				authVersion:             tt.fields.authVersion,
				archive:                 tt.fields.archive,
				shutdownIntentsNotifier: tt.fields.shutdownIntentsNotifier,
				OutputWriter:            tt.fields.OutputWriter,
				GravesLog:               tt.fields.GravesLog,
			}
			if got := x.gravesLogger(); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("MongoDump.gravesLogger() = %v, want %v", got, tt.want)
			}
			if err := x.CreateCollectionIntent("db", "skipped"); err != nil {
				t.Fatalf("MongoDump.CreateCollectionIntent() error = %v", err)
			}
			if got := strings.Contains(globalOut.String(), record); got != tt.wantGlobal {
				t.Errorf("record in the global logger = %v, want %v: %q",
					got, tt.wantGlobal, globalOut.String())
			}
			if got := strings.Contains(instanceOut.String(), record); got != tt.wantInstance {
				t.Errorf("record in the logger of the instance = %v, want %v: %q",
					got, tt.wantInstance, instanceOut.String())
			}
			if tt.wantInstance && globalOut.Len() != 0 {
				t.Errorf("the global logger wrote %q, want nothing", globalOut.String())
			}
		})
	}
}
